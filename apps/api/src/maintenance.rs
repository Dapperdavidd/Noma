//! Scheduled upkeep that the product depends on rather than merely benefits
//! from: reminding listers to reconfirm availability, making sure a shared
//! location really does stop being shared, and telling people when something
//! new matches a search they saved.

use crate::{email::EmailClient, notifications, saved_searches};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// A published listing is asked to be reconfirmed after this long.
const CONFIRMATION_DUE_DAYS: i32 = 30;
/// And not asked again for this long after a reminder.
const REMINDER_INTERVAL_DAYS: i32 = 14;
const REMINDER_BATCH: i64 = 200;
/// Saved searches checked per pass. A bound on the work one tick can do, not on
/// how many people may have alerts: the oldest-checked are always taken first,
/// so nothing is starved.
const ALERT_BATCH: i64 = 100;

/// Stop every location share that has passed its expiry, and erase the
/// coordinates with it.
///
/// Expiry is enforced on read as well, so a share is never visible past its
/// expiry even between runs. This exists so the stored position does not
/// outlive the appointment it was shared for.
pub async fn expire_location_shares(pool: &PgPool) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE inspection_location_shares
         SET stopped_at=now(),latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE stopped_at IS NULL AND expires_at<=now()",
    )
    .execute(pool)
    .await?;
    // Positions from shares that ended earlier are removed too, so no position
    // is kept beyond the day of the inspection it belonged to.
    sqlx::query(
        "UPDATE inspection_location_shares
         SET latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE stopped_at IS NOT NULL AND latitude IS NOT NULL
           AND stopped_at<now()-interval '24 hours'",
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/// Ask listers to reconfirm listings whose availability is overdue.
pub async fn remind_unconfirmed_listings(
    pool: &PgPool,
    email: &EmailClient,
) -> Result<u64, sqlx::Error> {
    let due: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT p.id,p.agent_id,p.title
         FROM properties p
         WHERE p.status='active'
           AND (p.availability_confirmed_at IS NULL
                OR p.availability_confirmed_at < now()-make_interval(days => $1))
           AND (p.stale_reminder_sent_at IS NULL
                OR p.stale_reminder_sent_at < now()-make_interval(days => $2))
         ORDER BY p.availability_confirmed_at NULLS FIRST
         LIMIT $3",
    )
    .bind(CONFIRMATION_DUE_DAYS)
    .bind(REMINDER_INTERVAL_DAYS)
    .bind(REMINDER_BATCH)
    .fetch_all(pool)
    .await?;
    let mut reminded = 0;
    for (property_id, agent_id, title) in due {
        let body = format!(
            "Confirm that {title} is still available at the listed price, or mark it as rented, sold or unavailable. Listings that are not confirmed are shown as unconfirmed to people searching."
        );
        let mut tx = pool.begin().await?;
        sqlx::query(
            "INSERT INTO notifications(id,user_id,kind,title,body,href)
             VALUES($1,$2,'listing_confirmation_due','Confirm your listing is still available',$3,'/dashboard')",
        )
        .bind(Uuid::new_v4())
        .bind(agent_id)
        .bind(&body)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE properties SET stale_reminder_sent_at=now() WHERE id=$1")
            .bind(property_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        reminded += 1;
        if email.configured()
            && let Ok(Some(address)) = notifications::activity_email(pool, agent_id).await
            && let Err(error) = email
                .activity(
                    &address,
                    "Is your NOMA listing still available?",
                    "Confirm your listing",
                    &body,
                    "/dashboard",
                )
                .await
        {
            tracing::warn!(%error, user_id=%agent_id, "Unable to deliver a listing confirmation reminder");
        }
    }
    Ok(reminded)
}

/// Tell people about new listings matching the searches they saved.
///
/// Each search advances only as far as the newest listing it actually reported,
/// so a listing published while this pass is running is picked up next time
/// rather than skipped. A search with nothing new is marked as checked but its
/// watermark is left where it was.
///
/// A missing email address, a declined email preference, or a failed send never
/// stops the in-app notification: the record of the match is the product, and
/// the email is a courtesy on top of it.
pub async fn send_saved_search_alerts(
    pool: &PgPool,
    email: &EmailClient,
    cadence: saved_searches::Cadence,
) -> Result<u64, sqlx::Error> {
    let due = saved_searches::due(pool, ALERT_BATCH, cadence).await?;
    let preview = saved_searches::preview_limit();
    let mut alerted = 0;
    for search in due {
        let (found, newest) = match saved_searches::new_matches(pool, &search).await {
            Ok(result) => result,
            Err(error) => {
                // A single unreadable saved search must not stop the pass for
                // everyone else.
                tracing::warn!(
                    saved_search=%search.id,
                    error=%error.1,
                    "A saved search could not be checked"
                );
                saved_searches::mark_checked(pool, search.id, 0, None).await?;
                continue;
            }
        };
        if found.is_empty() {
            saved_searches::mark_checked(pool, search.id, 0, None).await?;
            continue;
        }
        let shown: Vec<(String, String, String)> = found
            .iter()
            .take(preview)
            .map(|item| {
                let title = item
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("A property")
                    .to_owned();
                let price = item
                    .get("price")
                    .and_then(Value::as_i64)
                    .map(|amount| format!("\u{20a6}{amount}"))
                    .unwrap_or_default();
                let path = item
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(|slug| format!("/properties/{slug}"))
                    .unwrap_or_else(|| "/properties".to_owned());
                (title, price, path)
            })
            .collect();
        let more = found.len().saturating_sub(shown.len());
        let total = shown.len() + more;
        let body = format!(
            "{total} new {} matched \u{201c}{}\u{201d}: {}.",
            if total == 1 { "property" } else { "properties" },
            search.name,
            search.summary
        );
        // The in-app notification goes to the place these are managed; the
        // email goes straight to the results, because somebody who opened an
        // email wants the properties, not the settings.
        let href = "/saved-searches".to_owned();
        let results = saved_searches::search_path(&search.filters);

        sqlx::query(
            "INSERT INTO notifications(id,user_id,kind,title,body,href)
             VALUES($1,$2,'saved_search_matches',$3,$4,$5)",
        )
        .bind(Uuid::new_v4())
        .bind(search.user_id)
        .bind(format!("New for \u{201c}{}\u{201d}", search.name))
        .bind(&body)
        .bind(&href)
        .execute(pool)
        .await?;
        saved_searches::mark_checked(pool, search.id, total, newest).await?;
        alerted += 1;

        if email.configured()
            && let Ok(Some(address)) = saved_searches::alert_email(pool, search.user_id).await
            && let Err(error) = email
                .saved_search(
                    &address,
                    &crate::email::SavedSearchAlert {
                        search_name: &search.name,
                        summary: &search.summary,
                        listings: &shown,
                        more,
                        search_path: &results,
                        unsubscribe_token: &search.unsubscribe_token,
                    },
                )
                .await
        {
            tracing::warn!(%error, saved_search=%search.id, "Unable to deliver a saved-search alert");
        }
    }
    Ok(alerted)
}

/// Counts for the console's service-health view.
pub async fn pending_work(pool: &PgPool) -> Result<Value, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'location_shares_to_expire',(SELECT count(*) FROM inspection_location_shares WHERE stopped_at IS NULL AND expires_at<=now()),
            'listings_awaiting_confirmation',(SELECT count(*) FROM properties WHERE status='active' AND (availability_confirmed_at IS NULL OR availability_confirmed_at<now()-interval '30 days')),
            'saved_searches_with_alerts',(SELECT count(*) FROM saved_searches WHERE alerts_enabled),
            'saved_search_alerts_due',(SELECT count(*) FROM saved_searches WHERE alerts_enabled AND (last_alert_at IS NULL OR last_alert_at < now()-make_interval(hours => CASE frequency WHEN 'hourly' THEN $1 WHEN 'weekly' THEN $2 ELSE $3 END)))
         )",
    )
    // Same single definition of the cadence as the alert pass itself.
    .bind(saved_searches::frequency_hours("hourly"))
    .bind(saved_searches::frequency_hours("weekly"))
    .bind(saved_searches::frequency_hours("daily"))
    .fetch_one(pool)
    .await
}

pub fn spawn(pool: PgPool, email: EmailClient) {
    actix_web::rt::spawn(async move {
        // Expiring a share is time-sensitive, so this runs often; reminders are
        // rate-limited by `stale_reminder_sent_at` rather than by the interval.
        let mut schedule = actix_web::rt::time::interval(std::time::Duration::from_secs(60));
        let mut ticks: u64 = 0;
        loop {
            schedule.tick().await;
            match expire_location_shares(&pool).await {
                Ok(stopped) if stopped > 0 => {
                    tracing::info!(stopped, "Expired location shares were stopped")
                }
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "Expiring location shares failed"),
            }
            // Once an hour.
            if ticks.is_multiple_of(60) {
                match remind_unconfirmed_listings(&pool, &email).await {
                    Ok(reminded) if reminded > 0 => {
                        tracing::info!(reminded, "Listing confirmation reminders sent")
                    }
                    Ok(_) => {}
                    Err(error) => {
                        tracing::warn!(%error, "Sending listing confirmation reminders failed")
                    }
                }
                // Hourly is the finest cadence a saved search can ask for, so
                // this runs on the same tick.
                match send_saved_search_alerts(&pool, &email, saved_searches::Cadence::Respect)
                    .await
                {
                    Ok(alerted) if alerted > 0 => {
                        tracing::info!(alerted, "Saved-search alerts sent")
                    }
                    Ok(_) => {}
                    Err(error) => {
                        tracing::warn!(%error, "Sending saved-search alerts failed")
                    }
                }
            }
            ticks = ticks.wrapping_add(1);
        }
    });
}
