//! Inspection meeting points, and location sharing between the two people
//! attending one inspection.
//!
//! The rules below are deliberate and enforced on the server, not merely
//! offered in the interface:
//!
//! * A meeting point belongs to one inspection and is visible only to its two
//!   participants. It is never part of a public listing.
//! * Location sharing is off until a participant starts it, for one confirmed
//!   inspection, around the time of that appointment.
//! * A share always has an expiry, can be stopped at once, and keeps only the
//!   latest position. There is no position history, and no map of people.

use crate::{
    auth,
    email::EmailClient,
    error::{ApiError, bad},
    maps::Pin,
    notifications,
};
use actix_web::{HttpRequest, HttpResponse, http::StatusCode, web};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const DEFAULT_SHARE_MINUTES: i64 = 60;
const MAX_SHARE_MINUTES: i64 = 180;
/// Sharing opens this long before the appointment and closes this long after
/// it, so a share cannot be started days away from the inspection it claims.
const SHARE_WINDOW_HOURS: i64 = 4;

struct Participants {
    agent_id: Uuid,
    seeker_id: Uuid,
    status: String,
    proposed_at: DateTime<Utc>,
    property_title: String,
}

async fn participants(
    pool: &PgPool,
    inspection: Uuid,
    user: Uuid,
) -> Result<Participants, ApiError> {
    let row: Option<(Uuid, Uuid, String, DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT i.agent_id,i.seeker_id,i.status,i.proposed_at,p.title
         FROM inspections i JOIN properties p ON p.id=i.property_id
         WHERE i.id=$1 AND (i.agent_id=$2 OR i.seeker_id=$2)",
    )
    .bind(inspection)
    .bind(user)
    .fetch_optional(pool)
    .await?;
    // A non-participant is told the inspection does not exist rather than that
    // it exists and is none of their business.
    let (agent_id, seeker_id, status, proposed_at, property_title) =
        row.ok_or(ApiError(StatusCode::NOT_FOUND, "Inspection not found"))?;
    Ok(Participants {
        agent_id,
        seeker_id,
        status,
        proposed_at,
        property_title,
    })
}

#[derive(Deserialize)]
pub struct Meeting {
    meeting_point: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    note: Option<String>,
}

/// Set where and how to meet. The lister decides this, because they are the one
/// who knows the access arrangements for the property.
pub async fn set_meeting(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email: web::Data<EmailClient>,
    id: web::Path<Uuid>,
    body: web::Json<Meeting>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let detail = participants(&pool, *id, user.id).await?;
    if user.id != detail.agent_id {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Only the lister can set the meeting point for an inspection",
        ));
    }
    if !matches!(detail.status.as_str(), "requested" | "confirmed") {
        return Err(bad(
            "A meeting point can only be set for an open inspection",
        ));
    }
    let point = body.meeting_point.trim();
    if !(3..=300).contains(&point.len()) {
        return Err(bad("Describe the meeting point in 3–300 characters"));
    }
    let note = body
        .note
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if note.is_some_and(|value| value.len() > 1000) {
        return Err(bad("Keep the meeting note under 1,000 characters"));
    }
    if body.latitude.is_some() != body.longitude.is_some() {
        return Err(bad("A meeting pin needs both a latitude and a longitude"));
    }
    // A meeting pin is exact on purpose: it is shown only to the two people
    // attending, and a vague pin would defeat its point.
    let pin = match (body.latitude, body.longitude) {
        (Some(latitude), Some(longitude)) => Some(Pin::new(latitude, longitude)?),
        _ => None,
    };
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE inspections
         SET meeting_point=$1,meeting_latitude=$2,meeting_longitude=$3,meeting_note=$4,
             updated_at=now()
         WHERE id=$5",
    )
    .bind(point)
    .bind(pin.map(|pin| pin.latitude))
    .bind(pin.map(|pin| pin.longitude))
    .bind(note)
    .bind(*id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO notifications(id,user_id,kind,title,body,href)
         VALUES($1,$2,'inspection_meeting_set','Inspection meeting point set',$3,'/dashboard?tab=inspections')",
    )
    .bind(Uuid::new_v4())
    .bind(detail.seeker_id)
    .bind(format!(
        "The meeting point for {} is: {point}",
        detail.property_title
    ))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if email.configured()
        && let Some(address) = notifications::activity_email(&pool, detail.seeker_id).await?
        && let Err(error) = email
            .activity(
                &address,
                "Your NOMA inspection has a meeting point",
                "Meeting point set",
                &format!(
                    "The meeting point for {} is: {point}",
                    detail.property_title
                ),
                "/dashboard?tab=inspections",
            )
            .await
    {
        tracing::warn!(%error, user_id=%detail.seeker_id, "Unable to deliver meeting-point email");
    }
    Ok(HttpResponse::NoContent().finish())
}

/// The full picture of one inspection, for its two participants only.
pub async fn detail(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    participants(&pool, *id, user.id).await?;
    let data: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',i.id,'status',i.status,'proposed_at',i.proposed_at,'note',i.note,
            'confirmed_at',i.confirmed_at,'created_at',i.created_at,
            'role',CASE WHEN i.agent_id=$2 THEN 'host' ELSE 'guest' END,
            'meeting_point',i.meeting_point,'meeting_note',i.meeting_note,
            'meeting_latitude',i.meeting_latitude,'meeting_longitude',i.meeting_longitude,
            'property',jsonb_build_object(
                'id',p.id,'title',p.title,'slug',p.slug,
                'address',CASE WHEN i.agent_id=$2 OR p.location_precision='exact'
                    OR i.status IN ('confirmed','completed') THEN p.address END,
                'latitude',p.public_latitude,'longitude',p.public_longitude,
                'location_precision',p.location_precision),
            'other_party',CASE WHEN i.agent_id=$2
                THEN jsonb_build_object('id',seeker.id,'name',seeker.first_name || ' ' || seeker.last_name,'whatsapp',seeker.whatsapp)
                ELSE jsonb_build_object('id',agent.id,'name',agent.first_name || ' ' || agent.last_name,'whatsapp',agent.whatsapp) END,
            'timeline',COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id',e.id,'status',e.status,'note',e.note,'created_at',e.created_at,
                    'actor',(SELECT a.first_name || ' ' || a.last_name FROM users a WHERE a.id=e.actor_id)
                ) ORDER BY e.created_at)
                FROM inspection_events e WHERE e.inspection_id=i.id),'[]'::jsonb)
         )
         FROM inspections i
         JOIN properties p ON p.id=i.property_id
         JOIN users seeker ON seeker.id=i.seeker_id
         JOIN users agent ON agent.id=i.agent_id
         WHERE i.id=$1",
    )
    .bind(*id)
    .bind(user.id)
    .fetch_one(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(data))
}

#[derive(Deserialize)]
pub struct StartShare {
    minutes: Option<i64>,
}

/// Start sharing your location for this one appointment.
pub async fn start_share(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email: web::Data<EmailClient>,
    id: web::Path<Uuid>,
    body: web::Json<StartShare>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let detail = participants(&pool, *id, user.id).await?;
    if detail.status != "confirmed" {
        return Err(bad(
            "Location can only be shared for a confirmed inspection",
        ));
    }
    let now = Utc::now();
    let window = Duration::hours(SHARE_WINDOW_HOURS);
    if now < detail.proposed_at - window || now > detail.proposed_at + window {
        return Err(bad(
            "Location sharing opens a few hours around the inspection time",
        ));
    }
    let minutes = body
        .minutes
        .unwrap_or(DEFAULT_SHARE_MINUTES)
        .clamp(5, MAX_SHARE_MINUTES);
    let other = if user.id == detail.agent_id {
        detail.seeker_id
    } else {
        detail.agent_id
    };
    let share_id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    // Restarting replaces the previous share rather than stacking another one,
    // and the expiry is always rewritten so it can never be extended silently.
    sqlx::query(
        "UPDATE inspection_location_shares
         SET stopped_at=now(),latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE inspection_id=$1 AND user_id=$2 AND stopped_at IS NULL",
    )
    .bind(*id)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO inspection_location_shares(id,inspection_id,user_id,expires_at)
         VALUES($1,$2,$3,now()+make_interval(mins => $4))",
    )
    .bind(share_id)
    .bind(*id)
    .bind(user.id)
    .bind(minutes as i32)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO notifications(id,user_id,kind,title,body,href)
         VALUES($1,$2,'location_share_started','Location is being shared with you',$3,'/dashboard?tab=inspections')",
    )
    .bind(Uuid::new_v4())
    .bind(other)
    .bind(format!(
        "{} {} is sharing their location for the inspection of {} for the next {minutes} minutes.",
        user.first_name, user.last_name, detail.property_title
    ))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if email.configured()
        && let Some(address) = notifications::activity_email(&pool, other).await?
        && let Err(error) = email
            .activity(
                &address,
                "A location is being shared with you on NOMA",
                "Location sharing started",
                &format!(
                    "{} {} is sharing their location for the inspection of {}.",
                    user.first_name, user.last_name, detail.property_title
                ),
                "/dashboard?tab=inspections",
            )
            .await
    {
        tracing::warn!(%error, user_id=%other, "Unable to deliver location-sharing notice");
    }
    Ok(HttpResponse::Created().json(json!({
        "id": share_id,
        "minutes": minutes,
        "note": "Only the other person attending this inspection can see this, and it stops by itself when the time is up.",
    })))
}

#[derive(Deserialize)]
pub struct Position {
    latitude: f64,
    longitude: f64,
    accuracy_m: Option<i32>,
}

/// Report your current position into a share you already started.
pub async fn update_position(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<Position>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    participants(&pool, *id, user.id).await?;
    let pin = Pin::new(body.latitude, body.longitude)?;
    let accuracy = body
        .accuracy_m
        .filter(|value| (0..=100_000).contains(value));
    let updated = sqlx::query(
        "UPDATE inspection_location_shares
         SET latitude=$1,longitude=$2,accuracy_m=$3,position_updated_at=now()
         WHERE inspection_id=$4 AND user_id=$5 AND stopped_at IS NULL AND expires_at>now()",
    )
    .bind(pin.latitude)
    .bind(pin.longitude)
    .bind(accuracy)
    .bind(*id)
    .bind(user.id)
    .execute(pool.get_ref())
    .await?;
    if updated.rows_affected() == 0 {
        return Err(bad("You are not sharing your location for this inspection"));
    }
    Ok(HttpResponse::NoContent().finish())
}

/// Stop sharing immediately, and erase the position with it.
pub async fn stop_share(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    participants(&pool, *id, user.id).await?;
    sqlx::query(
        "UPDATE inspection_location_shares
         SET stopped_at=now(),latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE inspection_id=$1 AND user_id=$2 AND stopped_at IS NULL",
    )
    .bind(*id)
    .bind(user.id)
    .execute(pool.get_ref())
    .await?;
    Ok(HttpResponse::NoContent().finish())
}

/// The live shares for this inspection: your own, and the other participant's
/// if they started one.
///
/// Expiry is applied here as well as by the scheduled job, so a position is
/// never returned past its expiry even in the seconds before the job runs.
pub async fn shares(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    participants(&pool, *id, user.id).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'user_id',s.user_id,
            'name',u.first_name || ' ' || u.last_name,
            'is_you',s.user_id=$2,
            'latitude',s.latitude,'longitude',s.longitude,'accuracy_m',s.accuracy_m,
            'position_updated_at',s.position_updated_at,
            'started_at',s.started_at,'expires_at',s.expires_at
         )
         FROM inspection_location_shares s JOIN users u ON u.id=s.user_id
         WHERE s.inspection_id=$1 AND s.stopped_at IS NULL AND s.expires_at>now()
         ORDER BY s.started_at",
    )
    .bind(*id)
    .bind(user.id)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/inspections/{id}", web::get().to(detail))
        .route("/inspections/{id}/meeting", web::put().to(set_meeting))
        .route("/inspections/{id}/location", web::post().to(start_share))
        .route("/inspections/{id}/location", web::put().to(update_position))
        .route("/inspections/{id}/location", web::delete().to(stop_share))
        .route("/inspections/{id}/locations", web::get().to(shares));
}
