//! Operational views and moderation actions inside the private console.
//!
//! Every handler states the capability it needs, and every action that changes
//! something or opens submitted evidence writes an entry to the append-only
//! administrative history.

use super::access::{self, Capability};
use crate::{
    error::{ApiError, bad},
    pagination::{Page, cursor},
};
use actix_web::{HttpRequest, HttpResponse, http::StatusCode, web};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

/// Operational counts.
///
/// Metric names say exactly what they count. `signed_in_accounts` is the number
/// of accounts holding a live session, which is not the same as people using
/// NOMA right now, and the payment figures separate gross receipts from refunds
/// so neither is mistaken for profit.
pub async fn metrics(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let admin = access::require(&req, &pool, Capability::ViewOperations).await?;
    let finance = admin.level.allows(Capability::ViewFinance);
    let data: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
          'accounts_total',(SELECT count(*) FROM users WHERE is_active),
          'accounts_seekers',(SELECT count(*) FROM users WHERE is_active AND role='user'),
          'accounts_agents',(SELECT count(*) FROM users WHERE is_active AND role='agent'),
          'accounts_new_today',(SELECT count(*) FROM users WHERE created_at>=current_date),
          'signed_in_accounts',(SELECT count(DISTINCT user_id) FROM sessions WHERE expires_at>now()),
          'properties_total',(SELECT count(*) FROM properties),
          'properties_published',(SELECT count(*) FROM properties WHERE status='active'),
          'properties_draft',(SELECT count(*) FROM properties WHERE status='draft'),
          'properties_suspended',(SELECT count(*) FROM properties WHERE status='suspended'),
          'properties_edited_today',(SELECT count(*) FROM properties WHERE updated_at>=current_date),
          'properties_without_pin',(SELECT count(*) FROM properties WHERE status='active' AND public_latitude IS NULL),
          'properties_unconfirmed_30d',(SELECT count(*) FROM properties WHERE status='active' AND (availability_confirmed_at IS NULL OR availability_confirmed_at<now()-interval '30 days')),
          'photos_uploaded_today',(SELECT count(*) FROM image_uploads WHERE resource_type='image' AND created_at>=current_date),
          'videos_uploaded_today',(SELECT count(*) FROM image_uploads WHERE resource_type='video' AND created_at>=current_date),
          'uploads_awaiting_cleanup',(SELECT count(*) FROM image_uploads WHERE status IN ('pending','uploaded','pending_delete')),
          'queue_reports_open',(SELECT count(*) FROM property_reports WHERE status='open'),
          'queue_reports_overdue_48h',(SELECT count(*) FROM property_reports WHERE status='open' AND created_at<now()-interval '48 hours'),
          'queue_property_verifications',(SELECT count(*) FROM property_verification_applications WHERE status='pending'),
          'queue_agent_verifications',(SELECT count(*) FROM agent_verification_applications WHERE status='pending'),
          'inquiries_total',(SELECT count(*) FROM inquiries),
          'inquiries_new',(SELECT count(*) FROM inquiries WHERE status='new'),
          'inspections_upcoming',(SELECT count(*) FROM inspections WHERE status='confirmed' AND proposed_at>now()),
          'location_shares_live',(SELECT count(*) FROM inspection_location_shares WHERE stopped_at IS NULL AND expires_at>now()),
          'administrators_active',(SELECT count(*) FROM admin_members WHERE revoked_at IS NULL),
          'administrators_without_second_factor',(SELECT count(*) FROM admin_members WHERE revoked_at IS NULL AND totp_confirmed_at IS NULL)
        )",
    )
    .fetch_one(pool.get_ref())
    .await?;
    let mut data = data;
    if finance {
        let money: Value = sqlx::query_scalar(
            "SELECT jsonb_build_object(
                'payments_recorded',(SELECT count(*) FROM billing_purchases),
                'payments_succeeded',(SELECT count(*) FROM billing_purchases WHERE status='succeeded'),
                'payments_failed',(SELECT count(*) FROM billing_purchases WHERE status='failed'),
                'payments_refunded',(SELECT count(*) FROM billing_purchases WHERE status='refunded'),
                'gross_succeeded_kobo',(SELECT COALESCE(sum(amount_kobo),0) FROM billing_purchases WHERE status='succeeded'),
                'refunded_kobo',(SELECT COALESCE(sum(amount_kobo),0) FROM billing_purchases WHERE status='refunded'),
                'net_recorded_kobo',(SELECT COALESCE(sum(amount_kobo) FILTER (WHERE status='succeeded'),0)-COALESCE(sum(amount_kobo) FILTER (WHERE status='refunded'),0) FROM billing_purchases)
            )",
        )
        .fetch_one(pool.get_ref())
        .await?;
        if let (Some(target), Some(source)) = (data.as_object_mut(), money.as_object()) {
            for (key, value) in source {
                target.insert(key.clone(), value.clone());
            }
        }
    }
    Ok(HttpResponse::Ok().json(json!({
        "level": admin.level.as_str(),
        "metrics": data,
        "notes": {
            "signed_in_accounts": "Accounts holding a session that has not expired. Not a count of people currently browsing.",
            "net_recorded_kobo": "Successful payments recorded by NOMA minus refunds recorded by NOMA. Not profit, and not a substitute for reconciling against the payment provider.",
        },
    })))
}

fn paged(mut data: Vec<Value>, limit: i64) -> Value {
    let more = data.len() > limit as usize;
    data.truncate(limit as usize);
    let next_cursor = if more {
        data.last()
            .and_then(|item| Some(cursor(item["created_at"].as_str()?, item["id"].as_str()?)))
    } else {
        None
    };
    json!({"data": data, "next_cursor": next_cursor})
}

/// Review queues. The two verification queues contain submitted identity and
/// ownership evidence, so they need the evidence capability and each read is
/// recorded.
pub async fn queue(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    kind: web::Path<String>,
    page: web::Query<Page>,
) -> Result<HttpResponse, ApiError> {
    let kind = kind.into_inner();
    let evidence = matches!(kind.as_str(), "agents" | "property-verifications");
    let admin = access::require(
        &req,
        &pool,
        if evidence {
            Capability::ViewEvidence
        } else {
            Capability::ViewOperations
        },
    )
    .await?;
    let limit = page.limit();
    let cursor_value = page.decoded_cursor()?;
    let data: Vec<Value> = match kind.as_str() {
        "users" => {
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',u.id,'name',u.first_name || ' ' || u.last_name,
                    'email',u.email,'role',u.role,'is_active',u.is_active,
                    'is_verified',u.is_verified,'created_at',u.created_at,
                    'property_count',(SELECT count(*) FROM properties p WHERE p.agent_id=u.id),
                    'live_sessions',(SELECT count(*) FROM sessions s WHERE s.user_id=u.id AND s.expires_at>now()),
                    'is_administrator',EXISTS(SELECT 1 FROM admin_members m WHERE m.user_id=u.id AND m.revoked_at IS NULL)
                 ) FROM users u WHERE true",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (u.created_at,u.id)<(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY u.created_at DESC,u.id DESC LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "properties" => {
            let mut query: QueryBuilder<Postgres> =
                QueryBuilder::new(crate::properties::repository::CARD);
            query.push(" WHERE p.status IN ('active','suspended')");
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (p.created_at,p.id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY p.created_at,p.id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "unconfirmed" => {
            // Published listings whose availability has not been reconfirmed.
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',p.id,'title',p.title,'slug',p.slug,'price',p.price,
                    'city',c.name,'state',s.name,
                    'lister',u.first_name || ' ' || u.last_name,'lister_email',u.email,
                    'availability_confirmed_at',p.availability_confirmed_at,
                    'reminder_sent_at',p.stale_reminder_sent_at,
                    'created_at',p.created_at
                 )
                 FROM properties p
                 JOIN cities c ON c.id=p.city_id JOIN states s ON s.id=p.state_id
                 JOIN users u ON u.id=p.agent_id
                 WHERE p.status='active'
                   AND (p.availability_confirmed_at IS NULL
                        OR p.availability_confirmed_at<now()-interval '30 days')",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (p.created_at,p.id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY p.created_at,p.id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "missing-pins" => {
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',p.id,'title',p.title,'slug',p.slug,'address',p.address,
                    'city',c.name,'state',s.name,'area',a.name,
                    'lister',u.first_name || ' ' || u.last_name,
                    'created_at',p.created_at
                 )
                 FROM properties p
                 JOIN cities c ON c.id=p.city_id JOIN states s ON s.id=p.state_id
                 LEFT JOIN areas a ON a.id=p.area_id
                 JOIN users u ON u.id=p.agent_id
                 WHERE p.status='active' AND p.public_latitude IS NULL",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (p.created_at,p.id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY p.created_at,p.id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "agents" => {
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',a.user_id,'application_id',v.id,
                    'name',u.first_name || ' ' || u.last_name,'email',u.email,
                    'agency_name',a.agency_name,'verification_status',a.verification_status,
                    'license_number',a.license_number,'years_experience',a.years_experience,
                    'service_areas',a.service_areas,'website_url',a.website_url,
                    'created_at',v.submitted_at
                 )
                 FROM agent_verification_applications v
                 JOIN agent_profiles a ON a.user_id=v.agent_id
                 JOIN users u ON u.id=v.agent_id
                 WHERE v.status='pending'",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (v.submitted_at,a.user_id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY v.submitted_at,a.user_id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "property-verifications" => {
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',p.id,'application_id',v.id,'title',p.title,'slug',p.slug,
                    'applicant',u.first_name || ' ' || u.last_name,'applicant_email',u.email,
                    'lister_relationship',v.lister_relationship,
                    'evidence_type',v.evidence_type,
                    'document_reference',v.document_reference,
                    'evidence_note',v.evidence_note,'evidence_url',v.evidence_url,
                    'created_at',v.submitted_at
                 )
                 FROM property_verification_applications v
                 JOIN properties p ON p.id=v.property_id
                 JOIN users u ON u.id=v.applicant_id
                 WHERE v.status='pending'",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (v.submitted_at,p.id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY v.submitted_at,p.id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        "reports" => {
            let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
                "SELECT jsonb_build_object(
                    'id',r.id,'category',r.category,'details',r.details,'created_at',r.created_at,
                    'property_id',p.id,'property',p.title,'slug',p.slug,
                    'reporter',u.first_name || ' ' || u.last_name,'reporter_email',u.email
                 )
                 FROM property_reports r
                 JOIN properties p ON p.id=r.property_id
                 JOIN users u ON u.id=r.reporter_id
                 WHERE r.status='open'",
            );
            if let Some((created_at, id)) = cursor_value {
                query
                    .push(" AND (r.created_at,r.id)>(")
                    .push_bind(created_at)
                    .push(",")
                    .push_bind(id)
                    .push(")");
            }
            query
                .push(" ORDER BY r.created_at,r.id LIMIT ")
                .push_bind(limit + 1);
            query.build_query_scalar().fetch_all(pool.get_ref()).await?
        }
        _ => return Err(bad("Invalid review queue")),
    };
    if evidence && !data.is_empty() {
        access::record(
            pool.get_ref(),
            &admin,
            "evidence_queue_viewed",
            "queue",
            None,
            json!({"queue": kind, "items": data.len()}),
        )
        .await?;
    }
    Ok(HttpResponse::Ok().json(paged(data, limit)))
}

/// Listings that look like duplicates of each other: same city, listing type
/// and price, with an address that normalises to the same string. A suggestion
/// for a person to judge, never an automatic removal.
pub async fn duplicates(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    access::require(&req, &pool, Capability::ViewOperations).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'address_key',fingerprint,'city',city,'listing_type',listing_type,'price',price,
            'listings',listings
         )
         FROM (
            SELECT lower(regexp_replace(p.address,'[^a-zA-Z0-9]','','g')) AS fingerprint,
                   c.name AS city, p.listing_type, p.price,
                   jsonb_agg(jsonb_build_object(
                     'id',p.id,'title',p.title,'slug',p.slug,'status',p.status,
                     'lister',u.first_name || ' ' || u.last_name,'lister_email',u.email,
                     'created_at',p.created_at
                   ) ORDER BY p.created_at) AS listings,
                   count(*) AS total
            FROM properties p
            JOIN cities c ON c.id=p.city_id
            JOIN users u ON u.id=p.agent_id
            WHERE p.status IN ('active','draft')
            GROUP BY 1,2,3,4
         ) grouped
         WHERE total>1
         ORDER BY total DESC
         LIMIT 50",
    )
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

#[derive(Deserialize)]
pub struct Review {
    target_type: String,
    action: String,
    reason: String,
}

pub async fn review(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<Review>,
) -> Result<HttpResponse, ApiError> {
    // Approving verification states that NOMA checked somebody's evidence, so
    // it is treated as a sensitive action and asks for the second factor again.
    let sensitive = matches!(
        body.action.as_str(),
        "verify" | "reject_verification" | "reject"
    );
    let admin = if sensitive {
        access::require_fresh(&req, &pool, Capability::ViewEvidence).await?
    } else {
        access::require(&req, &pool, Capability::Moderate).await?
    };
    if !(5..=2000).contains(&body.reason.trim().len()) {
        return Err(bad("A review reason of 5–2,000 characters is required"));
    }
    let mut tx = pool.begin().await?;
    let changed = match (body.target_type.as_str(), body.action.as_str()) {
        ("property", "verify" | "reject_verification") => {
            sqlx::query(
                "WITH reviewed AS (
                    UPDATE property_verification_applications
                    SET status=$1,reviewer_id=$2,review_reason=$3,reviewed_at=now()
                    WHERE property_id=$4 AND status='pending'
                    RETURNING property_id
                 )
                 UPDATE properties p SET is_verified=$5,updated_at=now()
                 FROM reviewed r WHERE p.id=r.property_id AND p.status='active'",
            )
            .bind(if body.action == "verify" {
                "approved"
            } else {
                "rejected"
            })
            .bind(admin.user.id)
            .bind(body.reason.trim())
            .bind(*id)
            .bind(body.action == "verify")
            .execute(&mut *tx)
            .await?
        }
        ("property", "suspend") => {
            sqlx::query(
                "UPDATE properties SET status='suspended',is_verified=false,updated_at=now()
                 WHERE id=$1 AND status<>'suspended'",
            )
            .bind(*id)
            .execute(&mut *tx)
            .await?
        }
        ("property", "restore") => {
            sqlx::query(
                "UPDATE properties SET status='draft',updated_at=now()
                 WHERE id=$1 AND status='suspended'",
            )
            .bind(*id)
            .execute(&mut *tx)
            .await?
        }
        ("property", "feature") => {
            sqlx::query(
                "UPDATE properties SET featured_until=now()+interval '30 days',updated_at=now()
                 WHERE id=$1 AND status='active'",
            )
            .bind(*id)
            .execute(&mut *tx)
            .await?
        }
        ("property", "unfeature") => {
            sqlx::query("UPDATE properties SET featured_until=NULL,updated_at=now() WHERE id=$1")
                .bind(*id)
                .execute(&mut *tx)
                .await?
        }
        ("agent", "verify" | "reject") => {
            sqlx::query(
                "WITH reviewed AS (
                    UPDATE agent_verification_applications
                    SET status=$1,reviewer_id=$2,review_reason=$3,reviewed_at=now()
                    WHERE agent_id=$4 AND status='pending'
                    RETURNING agent_id
                 )
                 UPDATE agent_profiles a SET verification_status=$5,updated_at=now()
                 FROM reviewed r WHERE a.user_id=r.agent_id",
            )
            .bind(if body.action == "verify" {
                "approved"
            } else {
                "rejected"
            })
            .bind(admin.user.id)
            .bind(body.reason.trim())
            .bind(*id)
            .bind(if body.action == "verify" {
                "verified"
            } else {
                "rejected"
            })
            .execute(&mut *tx)
            .await?
        }
        _ => return Err(bad("Invalid review action")),
    };
    if changed.rows_affected() == 0 {
        return Err(bad("The item is unavailable for this action"));
    }
    if body.target_type == "property" && matches!(body.action.as_str(), "suspend" | "restore") {
        sqlx::query(
            "INSERT INTO property_status_events(id,property_id,actor_id,from_status,to_status,reason)
             SELECT $1,$2,$3,CASE WHEN $4='suspend' THEN 'active' ELSE 'suspended' END,
                    CASE WHEN $4='suspend' THEN 'suspended' ELSE 'draft' END,$5",
        )
        .bind(Uuid::new_v4())
        .bind(*id)
        .bind(admin.user.id)
        .bind(&body.action)
        .bind(body.reason.trim())
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "INSERT INTO moderation_events(id,actor_id,target_id,target_type,action,reason)
         VALUES($1,$2,$3,$4,$5,$6)",
    )
    .bind(Uuid::new_v4())
    .bind(admin.user.id)
    .bind(*id)
    .bind(&body.target_type)
    .bind(&body.action)
    .bind(body.reason.trim())
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        &format!("{}_{}", body.target_type, body.action),
        &body.target_type,
        Some(*id),
        json!({"reason": body.reason.trim()}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct ReportReview {
    action: String,
    reason: String,
}

pub async fn review_report(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<ReportReview>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require(&req, &pool, Capability::Moderate).await?;
    if !["resolved", "dismissed"].contains(&body.action.as_str()) {
        return Err(bad("Invalid report decision"));
    }
    if !(5..=2000).contains(&body.reason.trim().len()) {
        return Err(bad("A decision reason of 5–2,000 characters is required"));
    }
    let mut tx = pool.begin().await?;
    let changed = sqlx::query(
        "UPDATE property_reports
         SET status=$1,resolution_reason=$2,reviewed_by=$3,reviewed_at=now()
         WHERE id=$4 AND status='open'",
    )
    .bind(&body.action)
    .bind(body.reason.trim())
    .bind(admin.user.id)
    .bind(*id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(bad("The report is unavailable for this action"));
    }
    sqlx::query(
        "INSERT INTO moderation_events(id,actor_id,target_id,target_type,action,reason)
         VALUES($1,$2,$3,'report',$4,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(admin.user.id)
    .bind(*id)
    .bind(&body.action)
    .bind(body.reason.trim())
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        &format!("report_{}", body.action),
        "report",
        Some(*id),
        json!({"reason": body.reason.trim()}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct UserAction {
    action: String,
    reason: String,
}

pub async fn user_action(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<UserAction>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::Moderate).await?;
    if !["suspend", "reactivate"].contains(&body.action.as_str()) {
        return Err(bad("Invalid account action"));
    }
    if !(5..=2000).contains(&body.reason.trim().len()) {
        return Err(bad("A decision reason of 5–2,000 characters is required"));
    }
    if admin.user.id == *id {
        return Err(bad("You cannot change your own account from the console"));
    }
    let mut tx = pool.begin().await?;
    let target: Option<(bool, bool)> = sqlx::query_as(
        "SELECT u.is_active,
                EXISTS(SELECT 1 FROM admin_members m WHERE m.user_id=u.id AND m.revoked_at IS NULL)
         FROM users u WHERE u.id=$1 FOR UPDATE OF u",
    )
    .bind(*id)
    .fetch_optional(&mut *tx)
    .await?;
    let (active, administrator) =
        target.ok_or(ApiError(StatusCode::NOT_FOUND, "User not found"))?;
    if administrator {
        return Err(bad(
            "Revoke administrator access from the administrators page before suspending this account",
        ));
    }
    let should_be_active = body.action == "reactivate";
    if active == should_be_active {
        return Err(bad("The account is already in that state"));
    }
    sqlx::query("UPDATE users SET is_active=$1,updated_at=now() WHERE id=$2")
        .bind(should_be_active)
        .bind(*id)
        .execute(&mut *tx)
        .await?;
    if !should_be_active {
        sqlx::query("DELETE FROM sessions WHERE user_id=$1")
            .bind(*id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO property_status_events(id,property_id,actor_id,from_status,to_status,reason)
             SELECT gen_random_uuid(),p.id,$2,p.status,'suspended',$3
             FROM properties p WHERE p.agent_id=$1 AND p.status='active'",
        )
        .bind(*id)
        .bind(admin.user.id)
        .bind(body.reason.trim())
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE properties SET status='suspended',is_verified=false,updated_at=now()
             WHERE agent_id=$1 AND status='active'",
        )
        .bind(*id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE property_verification_applications SET status='withdrawn',reviewed_at=now()
             WHERE applicant_id=$1 AND status='pending'",
        )
        .bind(*id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE agent_verification_applications SET status='withdrawn',reviewed_at=now()
             WHERE agent_id=$1 AND status='pending'",
        )
        .bind(*id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE agent_profiles SET verification_status='unsubmitted',updated_at=now()
             WHERE user_id=$1",
        )
        .bind(*id)
        .execute(&mut *tx)
        .await?;
        // Suspending an account also ends any live location sharing it has.
        sqlx::query(
            "UPDATE inspection_location_shares SET stopped_at=now(),latitude=NULL,longitude=NULL
             WHERE user_id=$1 AND stopped_at IS NULL",
        )
        .bind(*id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "INSERT INTO moderation_events(id,actor_id,target_id,target_type,action,reason)
         VALUES($1,$2,$3,'user',$4,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(admin.user.id)
    .bind(*id)
    .bind(&body.action)
    .bind(body.reason.trim())
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        &format!("user_{}", body.action),
        "user",
        Some(*id),
        json!({"reason": body.reason.trim()}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

/// Correct a pin an owner or agent placed in the wrong spot.
#[derive(Deserialize)]
pub struct PinCorrection {
    latitude: f64,
    longitude: f64,
    reason: String,
}

pub async fn correct_pin(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<PinCorrection>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require(&req, &pool, Capability::Moderate).await?;
    if !(5..=500).contains(&body.reason.trim().len()) {
        return Err(bad(
            "Record a reason of 5–500 characters for this correction",
        ));
    }
    let pin = crate::maps::Pin::new(body.latitude, body.longitude)?;
    let mut tx = pool.begin().await?;
    let precision: Option<String> =
        sqlx::query_scalar("SELECT location_precision FROM properties WHERE id=$1 FOR UPDATE")
            .bind(*id)
            .fetch_optional(&mut *tx)
            .await?;
    let precision = precision.ok_or(ApiError(StatusCode::NOT_FOUND, "Property not found"))?;
    let public = pin.published(&precision);
    sqlx::query(
        "UPDATE properties
         SET latitude=$1,longitude=$2,public_latitude=$3,public_longitude=$4,
             coordinates_source='admin_correction',coordinates_updated_at=now(),updated_at=now()
         WHERE id=$5",
    )
    .bind(pin.latitude)
    .bind(pin.longitude)
    .bind(public.0)
    .bind(public.1)
    .bind(*id)
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        "property_pin_corrected",
        "property",
        Some(*id),
        json!({"reason": body.reason.trim()}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

/// Payments recorded by NOMA, for reconciliation against the provider.
pub async fn finance(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    page: web::Query<Page>,
) -> Result<HttpResponse, ApiError> {
    access::require(&req, &pool, Capability::ViewFinance).await?;
    let limit = page.limit();
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',p.id,'created_at',p.created_at,'status',p.status,
            'reference',p.provider_reference,'provider',p.provider,
            'amount_kobo',p.amount_kobo,'currency',p.currency,'paid_at',p.paid_at,
            'product',b.name,'product_id',p.product_id,
            'customer',u.email,'property_id',p.property_id
         )
         FROM billing_purchases p
         JOIN billing_products b ON b.id=p.product_id
         JOIN users u ON u.id=p.user_id
         ORDER BY p.created_at DESC,p.id DESC LIMIT $1",
    )
    .bind(limit)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "data": data,
        "note": "These are the records NOMA holds. They must be reconciled against the payment provider's own transaction and settlement reports before being treated as accounts.",
    })))
}

#[derive(Deserialize)]
pub struct Refund {
    reason: String,
}

/// Record a refund that was issued.
///
/// This writes NOMA's own record. It does not move money: the refund is made in
/// the payment provider's dashboard, and recorded here so the two can be
/// reconciled. Saying so plainly matters more than appearing to do more.
pub async fn record_refund(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<Refund>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::ManageFinance).await?;
    if !(5..=2000).contains(&body.reason.trim().len()) {
        return Err(bad("Record a reason of 5–2,000 characters for this refund"));
    }
    let mut tx = pool.begin().await?;
    let purchase: Option<(String, i64, String)> = sqlx::query_as(
        "SELECT status,amount_kobo,provider_reference FROM billing_purchases
         WHERE id=$1 FOR UPDATE",
    )
    .bind(*id)
    .fetch_optional(&mut *tx)
    .await?;
    let (status, amount, reference) =
        purchase.ok_or(ApiError(StatusCode::NOT_FOUND, "Payment not found"))?;
    if status != "succeeded" {
        return Err(bad("Only a successful payment can be refunded"));
    }
    sqlx::query(
        "UPDATE billing_purchases
         SET status='refunded',refunded_at=now(),refund_reason=$2,refunded_by=$3,updated_at=now()
         WHERE id=$1",
    )
    .bind(*id)
    .bind(body.reason.trim())
    .bind(admin.user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO billing_events(id,purchase_id,kind,amount_kobo,provider_reference,actor_id,note)
         VALUES($1,$2,'refunded',$3,$4,$5,$6)",
    )
    .bind(Uuid::new_v4())
    .bind(*id)
    .bind(amount)
    .bind(&reference)
    .bind(admin.user.id)
    .bind(body.reason.trim())
    .execute(&mut *tx)
    .await?;
    // A refunded promotion stops being a promotion.
    sqlx::query(
        "UPDATE properties SET featured_until=NULL,updated_at=now()
         WHERE id=(SELECT property_id FROM billing_purchases WHERE id=$1)",
    )
    .bind(*id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM billing_entitlements WHERE purchase_id=$1")
        .bind(*id)
        .execute(&mut *tx)
        .await?;
    access::record(
        &mut *tx,
        &admin,
        "payment_refund_recorded",
        "payment",
        Some(*id),
        json!({"reason": body.reason.trim(), "amount_kobo": amount, "reference": reference}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::Ok().json(json!({
        "note": "Recorded in NOMA. Issue the refund itself in the payment provider's dashboard and reconcile both records.",
    })))
}

/// The recorded money events for one payment, in order.
pub async fn payment_events(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    access::require(&req, &pool, Capability::ViewFinance).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',e.id,'kind',e.kind,'amount_kobo',e.amount_kobo,'currency',e.currency,
            'provider_reference',e.provider_reference,'note',e.note,'created_at',e.created_at,
            'actor',(SELECT u.email FROM users u WHERE u.id=e.actor_id)
         )
         FROM billing_events e WHERE e.purchase_id=$1
         ORDER BY e.created_at,e.id",
    )
    .bind(*id)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

/// Run the saved-search alert pass now.
///
/// It runs on a timer anyway. This exists because "the alerts have not gone
/// out" is a thing an operator needs to be able to act on at the moment they
/// notice it, rather than wait an hour to see whether the timer fixes itself.
/// It is idempotent: each search advances its own watermark, so running it
/// twice does not send anything twice.
pub async fn run_saved_search_alerts(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    // Sending mail to people is a moderation-level action, and a fresh second
    // factor is required because it reaches outside NOMA.
    let admin = access::require_fresh(&req, &pool, Capability::Moderate).await?;
    let email = crate::email::EmailClient::from_env();
    // "Run now" means now: every enabled search is checked, not only those
    // whose own interval happens to have elapsed. Repeating it is harmless
    // because each search only ever reports what is newer than its watermark.
    let alerted = crate::maintenance::send_saved_search_alerts(
        pool.get_ref(),
        &email,
        crate::saved_searches::Cadence::Ignore,
    )
    .await
    .map_err(|error| {
        tracing::error!(%error, "A requested saved-search alert pass failed");
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "The alert pass could not be completed",
        )
    })?;
    access::record(
        pool.get_ref(),
        &admin,
        "saved_search_alerts_run",
        "maintenance",
        None,
        json!({"searches_alerted": alerted}),
    )
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "searches_alerted": alerted,
        "note": "Each saved search advances its own watermark, so running this again will not repeat an alert.",
    })))
}

/// Service health as the console sees it.
pub async fn health(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    access::require(&req, &pool, Capability::ViewOperations).await?;
    let database = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(pool.get_ref())
        .await
        .is_ok();
    let pending: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'oldest_open_report',(SELECT min(created_at) FROM property_reports WHERE status='open'),
            'oldest_pending_property_verification',(SELECT min(submitted_at) FROM property_verification_applications WHERE status='pending'),
            'oldest_pending_agent_verification',(SELECT min(submitted_at) FROM agent_verification_applications WHERE status='pending'),
            'uploads_awaiting_cleanup',(SELECT count(*) FROM image_uploads WHERE status IN ('pending','uploaded','pending_delete')),
            'expired_sessions_awaiting_cleanup',(SELECT count(*) FROM sessions WHERE expires_at<=now())
         )",
    )
    .fetch_one(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "database": database,
        "email_configured": crate::email::EmailClient::from_env().configured(),
        "payments_enabled": std::env::var("PAYSTACK_SECRET_KEY").is_ok_and(|value| !value.trim().is_empty()),
        "maps_configured": crate::maps::configured(),
        "queues": pending,
        "upkeep": crate::maintenance::pending_work(pool.get_ref()).await?,
    })))
}
