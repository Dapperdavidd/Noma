//! Scheduled upkeep that the product depends on rather than merely benefits
//! from: reminding listers to reconfirm availability, and making sure a shared
//! location really does stop being shared.

use crate::{email::EmailClient, notifications};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// A published listing is asked to be reconfirmed after this long.
const CONFIRMATION_DUE_DAYS: i32 = 30;
/// And not asked again for this long after a reminder.
const REMINDER_INTERVAL_DAYS: i32 = 14;
const REMINDER_BATCH: i64 = 200;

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

/// Counts for the console's service-health view.
pub async fn pending_work(pool: &PgPool) -> Result<Value, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'location_shares_to_expire',(SELECT count(*) FROM inspection_location_shares WHERE stopped_at IS NULL AND expires_at<=now()),
            'listings_awaiting_confirmation',(SELECT count(*) FROM properties WHERE status='active' AND (availability_confirmed_at IS NULL OR availability_confirmed_at<now()-interval '30 days'))
         )",
    )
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
            }
            ticks = ticks.wrapping_add(1);
        }
    });
}
