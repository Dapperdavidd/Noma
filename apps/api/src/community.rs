use crate::{
    auth,
    email::EmailClient,
    error::{ApiError, bad},
    notifications,
    pagination::{Page, cursor},
};
use actix_web::{HttpRequest, HttpResponse, web};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;
pub async fn locations(pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let data:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',s.id,'name',s.name,'cities',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'areas',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) ORDER BY a.name) FROM areas a WHERE a.city_id=c.id),'[]'::jsonb)) ORDER BY c.name) FROM cities c WHERE c.state_id=s.id),'[]'::jsonb)) FROM states s ORDER BY s.name").fetch_all(pool.get_ref()).await?;
    Ok(HttpResponse::Ok().json(data))
}
pub async fn favorites(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT property_id FROM favorites WHERE user_id=$1 ORDER BY created_at DESC",
    )
    .bind(user.id)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(ids))
}
pub async fn favorite(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    if req.method() == actix_web::http::Method::DELETE {
        sqlx::query("DELETE FROM favorites WHERE user_id=$1 AND property_id=$2")
            .bind(user.id)
            .bind(*id)
            .execute(pool.get_ref())
            .await?;
    } else {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM properties WHERE id=$1 AND status='active')",
        )
        .bind(*id)
        .fetch_one(pool.get_ref())
        .await?;
        if !exists {
            return Err(bad("This listing is unavailable"));
        }
        sqlx::query(
            "INSERT INTO favorites(user_id,property_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        )
        .bind(user.id)
        .bind(*id)
        .execute(pool.get_ref())
        .await?;
    }
    Ok(HttpResponse::NoContent().finish())
}
#[derive(Deserialize)]
pub struct Inquiry {
    message: String,
}
pub async fn inquire(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email: web::Data<EmailClient>,
    id: web::Path<Uuid>,
    body: web::Json<Inquiry>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    if !(10..=3000).contains(&body.message.trim().len()) {
        return Err(bad("Message must contain 10–3,000 characters"));
    }
    let listing: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT agent_id,title FROM properties WHERE id=$1 AND status='active' AND agent_id<>$2",
    )
    .bind(*id)
    .bind(user.id)
    .fetch_optional(pool.get_ref())
    .await?;
    let (agent_id, property_title) =
        listing.ok_or_else(|| bad("You cannot inquire about this listing"))?;
    let mut tx = pool.begin().await?;
    let inquiry_id = Uuid::new_v4();
    sqlx::query("INSERT INTO inquiries(id,property_id,user_id,message) VALUES($1,$2,$3,$4)")
        .bind(inquiry_id)
        .bind(*id)
        .bind(user.id)
        .bind(body.message.trim())
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO notifications(id,user_id,kind,title,body,href)
         SELECT $1,p.agent_id,'inquiry_received','New property inquiry',
                $2 || ' sent an inquiry about ' || p.title,
                '/dashboard?tab=inquiries'
         FROM properties p WHERE p.id=$3",
    )
    .bind(Uuid::new_v4())
    .bind(format!("{} {}", user.first_name, user.last_name))
    .bind(*id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if email.configured()
        && let Some(address) = notifications::activity_email(&pool, agent_id).await?
        && let Err(error) = email
            .activity(
                &address,
                "New inquiry on NOMA",
                "A property seeker contacted you",
                &format!(
                    "{} {} sent an inquiry about {property_title}.",
                    user.first_name, user.last_name
                ),
                "/dashboard?tab=inquiries",
            )
            .await
    {
        tracing::warn!(%error, user_id=%agent_id, "Unable to deliver inquiry email");
    }
    Ok(HttpResponse::Created().finish())
}
pub async fn leads(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    page: web::Query<Page>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let limit = page.limit();
    let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT jsonb_build_object(
            'id',i.id,'message',i.message,'status',i.status,'channel',i.channel,
            'owner_note',i.owner_note,'created_at',i.created_at,'updated_at',i.updated_at,
            'property',p.title,'property_slug',p.slug,
            'name',u.first_name || ' ' || u.last_name,'email',u.email,
            'whatsapp',u.whatsapp,'phone',u.phone,
            'events',(SELECT count(*) FROM inquiry_events e WHERE e.inquiry_id=i.id)
         ) FROM inquiries i JOIN properties p ON p.id=i.property_id JOIN users u ON u.id=i.user_id WHERE p.agent_id=",
    );
    query.push_bind(user.id);
    if let Some((created_at, id)) = page.decoded_cursor()? {
        query
            .push(" AND (i.created_at,i.id)<(")
            .push_bind(created_at)
            .push(",")
            .push_bind(id)
            .push(")");
    }
    query
        .push(" ORDER BY i.created_at DESC,i.id DESC LIMIT ")
        .push_bind(limit + 1);
    let mut data: Vec<Value> = query.build_query_scalar().fetch_all(pool.get_ref()).await?;
    let more = data.len() > limit as usize;
    data.truncate(limit as usize);
    let next_cursor = if more {
        data.last()
            .and_then(|lead| Some(cursor(lead["created_at"].as_str()?, lead["id"].as_str()?)))
    } else {
        None
    };
    Ok(HttpResponse::Ok().json(json!({"data":data,"next_cursor":next_cursor})))
}

pub async fn dashboard_summary(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let (total_properties, active_properties, inquiries): (i64, i64, i64) =
        sqlx::query_as(
            "SELECT COUNT(*)::bigint, COUNT(*) FILTER (WHERE status='active')::bigint, (SELECT COUNT(*)::bigint FROM inquiries i JOIN properties owned ON owned.id=i.property_id WHERE owned.agent_id=$1) FROM properties WHERE agent_id=$1",
        )
        .bind(user.id)
        .fetch_one(pool.get_ref())
        .await?;
    Ok(HttpResponse::Ok().json(json!({
        "total_properties": total_properties,
        "active_properties": active_properties,
        "inquiries": inquiries,
    })))
}

pub async fn saved_properties(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    page: web::Query<Page>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let limit = page.limit();
    let mut query: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT f.property_id,f.created_at FROM favorites f JOIN properties p ON p.id=f.property_id WHERE f.user_id=",
    );
    query.push_bind(user.id).push(" AND p.status='active'");
    if let Some((created_at, id)) = page.decoded_cursor()? {
        query
            .push(" AND (f.created_at,f.property_id)<(")
            .push_bind(created_at)
            .push(",")
            .push_bind(id)
            .push(")");
    }
    query
        .push(" ORDER BY f.created_at DESC,f.property_id DESC LIMIT ")
        .push_bind(limit + 1);
    let mut saved: Vec<(Uuid, DateTime<Utc>)> =
        query.build_query_as().fetch_all(pool.get_ref()).await?;
    let more = saved.len() > limit as usize;
    saved.truncate(limit as usize);
    let next_cursor = if more {
        saved
            .last()
            .map(|(id, created_at)| cursor(&created_at.to_rfc3339(), &id.to_string()))
    } else {
        None
    };
    let ids: Vec<Uuid> = saved.into_iter().map(|(id, _)| id).collect();
    let data: Vec<Value> = if ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(&format!(
            "{} WHERE p.id=ANY($1) ORDER BY array_position($1,p.id)",
            crate::properties::repository::CARD
        ))
        .bind(&ids)
        .fetch_all(pool.get_ref())
        .await?
    };
    Ok(HttpResponse::Ok().json(json!({"data":data,"next_cursor":next_cursor})))
}

pub async fn amenities(pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let data: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(a) FROM amenities a ORDER BY name")
        .fetch_all(pool.get_ref())
        .await?;
    Ok(HttpResponse::Ok().json(data))
}
#[derive(Deserialize)]
pub struct LeadStatus {
    status: String,
    /// Where the lister says the conversation continued. NOMA records only
    /// that claim: it has no visibility into a private WhatsApp or phone
    /// conversation and never represents one as a known outcome.
    channel: Option<String>,
    note: Option<String>,
}

const LEAD_CHANNELS: [&str; 5] = ["on_platform", "whatsapp", "telegram", "phone", "instagram"];

/// The recorded history of one inquiry.
///
/// Both people can read it, but the lister's notes and the channel they recorded
/// are private to the lister, so the person who inquired gets the dates and
/// statuses alone.
pub async fn lead_timeline(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let lister: Option<bool> = sqlx::query_scalar(
        "SELECT p.agent_id=$2 FROM inquiries i JOIN properties p ON p.id=i.property_id
         WHERE i.id=$1 AND (p.agent_id=$2 OR i.user_id=$2)",
    )
    .bind(*id)
    .bind(user.id)
    .fetch_optional(pool.get_ref())
    .await?;
    let Some(lister) = lister else {
        return Err(ApiError(
            actix_web::http::StatusCode::NOT_FOUND,
            "Inquiry not found",
        ));
    };
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',e.id,'status',e.status,'channel',CASE WHEN $2 THEN e.channel END,
            'note',CASE WHEN $2 THEN e.note END,
            'created_at',e.created_at,
            'actor',(SELECT u.first_name || ' ' || u.last_name FROM users u WHERE u.id=e.actor_id)
         )
         FROM inquiry_events e WHERE e.inquiry_id=$1
         ORDER BY e.created_at,e.id",
    )
    .bind(*id)
    .bind(lister)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "data": data,
        "note": "NOMA records what happened on NOMA. A channel shows where the lister said the conversation continued; the content of an off-platform conversation is not known to NOMA.",
    })))
}
pub async fn lead_status(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email: web::Data<EmailClient>,
    id: web::Path<Uuid>,
    body: web::Json<LeadStatus>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    if !["new", "contacted", "closed"].contains(&body.status.as_str()) {
        return Err(bad("Invalid inquiry status"));
    }
    let channel = body
        .channel
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if channel.is_some_and(|value| !LEAD_CHANNELS.contains(&value)) {
        return Err(bad("Invalid contact channel"));
    }
    let note = body
        .note
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if note.is_some_and(|value| value.len() > 2000) {
        return Err(bad("Keep the note under 2,000 characters"));
    }
    let mut tx = pool.begin().await?;
    let previous: Option<String> =
        sqlx::query_scalar("SELECT status FROM inquiries WHERE id=$1 FOR UPDATE")
            .bind(*id)
            .fetch_optional(&mut *tx)
            .await?;
    let updated: Option<(Uuid, String, String)> = sqlx::query_as(
        "UPDATE inquiries i
         SET status=$1,
             channel=COALESCE($4,i.channel),
             owner_note=COALESCE($5,i.owner_note),
             updated_at=now()
         FROM properties p
         WHERE i.property_id=p.id AND i.id=$2 AND p.agent_id=$3
         RETURNING i.user_id,p.title,p.slug",
    )
    .bind(&body.status)
    .bind(*id)
    .bind(user.id)
    .bind(channel)
    .bind(note)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((recipient, property, slug)) = updated else {
        return Err(ApiError(
            actix_web::http::StatusCode::NOT_FOUND,
            "Inquiry not found",
        ));
    };
    sqlx::query(
        "INSERT INTO inquiry_events(id,inquiry_id,actor_id,status,channel,note)
         VALUES($1,$2,$3,$4,$5,$6)",
    )
    .bind(Uuid::new_v4())
    .bind(*id)
    .bind(user.id)
    .bind(&body.status)
    .bind(channel)
    .bind(note)
    .execute(&mut *tx)
    .await?;
    // The person who inquired hears about a real change only. Saving a private
    // note, or putting an inquiry back to new, is the lister's own bookkeeping.
    let news = match body.status.as_str() {
        _ if previous.as_deref() == Some(body.status.as_str()) => None,
        "contacted" => Some(format!(
            "The lister marked your inquiry about {property} as contacted."
        )),
        "closed" => Some(format!("The lister closed your inquiry about {property}.")),
        _ => None,
    };
    let href = format!("/properties/{slug}");
    if let Some(news) = &news {
        sqlx::query(
            "INSERT INTO notifications(id,user_id,kind,title,body,href)
             VALUES($1,$2,'inquiry_updated','Inquiry updated',$3,$4)",
        )
        .bind(Uuid::new_v4())
        .bind(recipient)
        .bind(news)
        .bind(&href)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if let Some(news) = news
        && email.configured()
        && let Some(address) = notifications::activity_email(&pool, recipient).await?
        && let Err(error) = email
            .activity(
                &address,
                "Your NOMA inquiry was updated",
                "Inquiry status updated",
                &news,
                &href,
            )
            .await
    {
        tracing::warn!(%error, user_id=%recipient, "Unable to deliver inquiry-status email");
    }
    Ok(HttpResponse::NoContent().finish())
}
pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/locations", web::get().to(locations))
        .route("/amenities", web::get().to(amenities))
        .route("/dashboard/inquiries/{id}", web::patch().to(lead_status))
        .route(
            "/dashboard/inquiries/{id}/timeline",
            web::get().to(lead_timeline),
        )
        .route("/favorites", web::get().to(favorites))
        .route("/favorites/properties", web::get().to(saved_properties))
        .route("/favorites/{id}", web::put().to(favorite))
        .route("/favorites/{id}", web::delete().to(favorite))
        .route("/properties/{id}/inquiries", web::post().to(inquire))
        .route("/dashboard/summary", web::get().to(dashboard_summary))
        .route("/dashboard/inquiries", web::get().to(leads));
}
