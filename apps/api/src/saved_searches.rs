//! Saved searches, and alerts when something new matches one.
//!
//! Two rules shape this module.
//!
//! Alerts are opt-in and separately switchable: saving a search is a
//! convenience, and agreeing to be emailed about it is a different decision
//! made later. A new saved search never emails anything until its owner turns
//! alerts on.
//!
//! An alert matches exactly what the site searches. The stored filters are the
//! same shape the public search endpoint accepts, and matching runs through the
//! same query builder, so there is no second idea of what "a 2-bedroom flat in
//! Lekki under 5 million" means that could quietly drift from the first.

use crate::{
    auth,
    error::{ApiError, bad},
    properties::dto::Search,
};
use actix_web::{HttpRequest, HttpResponse, web};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Most saved searches one person may keep. Generous for real use, and a bound
/// on how much alert work a single account can create.
const MAX_PER_PERSON: i64 = 25;

/// Listings named in one alert. Beyond this the alert says how many more there
/// are and links to the search.
const PREVIEW_LISTINGS: usize = 4;

pub fn valid_frequency(value: &str) -> bool {
    matches!(value, "hourly" | "daily" | "weekly")
}

/// Hours that must pass between alerts for each frequency.
pub fn frequency_hours(frequency: &str) -> i32 {
    match frequency {
        "hourly" => 1,
        "weekly" => 168,
        // Anything unexpected is treated as the gentler daily cadence rather
        // than as the most frequent one.
        _ => 24,
    }
}

#[derive(Deserialize)]
pub struct Upsert {
    name: String,
    /// The search, as the query string the site would use. Parsed here so an
    /// unusable filter is refused when it is saved rather than silently
    /// matching nothing for weeks.
    query: String,
    alerts_enabled: Option<bool>,
    frequency: Option<String>,
}

/// Turn a stored query string into the filters the search builder accepts.
///
/// Paging has no meaning for a saved search, so a cursor or limit carried over
/// from the URL the person saved is dropped rather than honoured.
pub fn filters_from_query(query: &str) -> Result<Search, ApiError> {
    let trimmed = query.trim().trim_start_matches('?');
    if trimmed.len() > 2000 {
        return Err(bad("That search is too long to save"));
    }
    let mut search: Search =
        serde_urlencoded::from_str(trimmed).map_err(|_| bad("That search could not be saved"))?;
    search.cursor = None;
    search.limit = None;
    search.published_after = None;
    Ok(search)
}

/// Re-render stored filters as a query string, so the API hands back something
/// the site can navigate to directly.
fn query_from_filters(filters: &Value) -> String {
    let Some(map) = filters.as_object() else {
        return String::new();
    };
    let mut pairs: Vec<(String, String)> = map
        .iter()
        .filter(|(_, value)| !value.is_null())
        .map(|(key, value)| {
            let text = match value {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            (key.clone(), text)
        })
        .collect();
    // Stable order, so the same saved search always produces the same link.
    pairs.sort();
    serde_urlencoded::to_string(pairs).unwrap_or_default()
}

/// Where the site shows the results of a saved search.
pub fn search_path(filters: &Value) -> String {
    let query = query_from_filters(filters);
    if query.is_empty() {
        "/properties".to_owned()
    } else {
        format!("/properties?{query}")
    }
}

/// A short readable description of a search, for a notification and an email.
///
/// Deliberately built from the filters rather than from place names looked up
/// per alert: it has to be good enough to recognise which search fired, not to
/// restate every filter.
pub fn summarise(filters: &Value) -> String {
    let text = |key: &str| filters.get(key).and_then(Value::as_str);
    let number = |key: &str| filters.get(key).and_then(Value::as_i64);
    let mut parts: Vec<String> = Vec::new();
    if let Some(bedrooms) = number("min_bedrooms") {
        parts.push(format!("{bedrooms}+ bedroom"));
    }
    parts.push(
        match text("property_type") {
            Some("apartment") => "apartments",
            Some("house") => "houses",
            Some("duplex") => "duplexes",
            Some("land") => "land",
            Some("commercial") => "commercial spaces",
            Some("office") => "offices",
            _ => "properties",
        }
        .to_owned(),
    );
    match text("listing_type") {
        Some("sale") => parts.push("for sale".into()),
        Some("rent") => parts.push("to rent".into()),
        Some("short_let") => parts.push("for short let".into()),
        _ => {}
    }
    if let Some(words) = text("q") {
        parts.push(format!("matching \u{201c}{words}\u{201d}"));
    }
    if let Some(maximum) = number("max_price") {
        parts.push(format!("up to {}", crate::seo::naira(maximum)));
    } else if let Some(maximum) = number("max_move_in") {
        parts.push(format!("up to {} to move in", crate::seo::naira(maximum)));
    }
    if filters.get("near_latitude").is_some() {
        parts.push("near a chosen point".into());
    }
    parts.join(" ")
}

fn row() -> &'static str {
    "jsonb_build_object(
        'id',id,'name',name,'filters',filters,'summary',summary,
        'alerts_enabled',alerts_enabled,'frequency',frequency,
        'last_alert_at',last_alert_at,'last_match_count',last_match_count,
        'created_at',created_at
     )"
}

pub async fn list(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT {} FROM saved_searches WHERE user_id=$1 ORDER BY created_at DESC",
        row()
    ))
    .bind(user.id)
    .fetch_all(pool.get_ref())
    .await?;
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut item| {
            // The link the site should open for this search.
            if let Some(object) = item.as_object_mut() {
                let query = object
                    .get("filters")
                    .map(query_from_filters)
                    .unwrap_or_default();
                object.insert("query".into(), Value::String(query));
            }
            item
        })
        .collect();
    let email_enabled: bool = sqlx::query_scalar(
        "SELECT COALESCE((SELECT email_saved_searches FROM notification_preferences WHERE user_id=$1),true)",
    )
    .bind(user.id)
    .fetch_one(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "data": items,
        "email_enabled": email_enabled,
        "limit": MAX_PER_PERSON,
    })))
}

pub async fn create(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<Upsert>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(bad("Give this search a name of up to 80 characters"));
    }
    let frequency = body.frequency.as_deref().unwrap_or("daily");
    if !valid_frequency(frequency) {
        return Err(bad("Choose hourly, daily or weekly alerts"));
    }
    let filters = filters_from_query(&body.query)?;
    let filters =
        serde_json::to_value(&filters).map_err(|_| bad("That search could not be saved"))?;
    let filters = prune(filters);

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM saved_searches WHERE user_id=$1")
        .bind(user.id)
        .fetch_one(pool.get_ref())
        .await?;
    if count >= MAX_PER_PERSON {
        return Err(bad(
            "You have reached the limit for saved searches. Delete one to save another.",
        ));
    }

    let summary = summarise(&filters);
    let id = Uuid::new_v4();
    let result = sqlx::query(
        "INSERT INTO saved_searches(id,user_id,name,filters,summary,alerts_enabled,frequency,unsubscribe_token)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(id)
    .bind(user.id)
    .bind(name)
    .bind(&filters)
    .bind(&summary)
    .bind(body.alerts_enabled.unwrap_or(false))
    .bind(frequency)
    .bind(auth::random_token())
    .execute(pool.get_ref())
    .await;
    if let Err(sqlx::Error::Database(error)) = &result
        && error.constraint() == Some("saved_searches_one_name_per_person")
    {
        return Err(bad("You already have a saved search with that name"));
    }
    result?;
    Ok(HttpResponse::Created().json(json!({"id":id,"summary":summary})))
}

#[derive(Deserialize)]
pub struct Update {
    name: Option<String>,
    alerts_enabled: Option<bool>,
    frequency: Option<String>,
}

pub async fn update(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<Update>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    if let Some(frequency) = body.frequency.as_deref()
        && !valid_frequency(frequency)
    {
        return Err(bad("Choose hourly, daily or weekly alerts"));
    }
    if let Some(name) = body.name.as_deref()
        && (name.trim().is_empty() || name.trim().chars().count() > 80)
    {
        return Err(bad("Give this search a name of up to 80 characters"));
    }
    // Switching alerts on replaces the unsubscribe capability, so a link from
    // an old email cannot switch the new subscription off.
    let result = sqlx::query(
        "UPDATE saved_searches SET
            name=COALESCE($3,name),
            alerts_enabled=COALESCE($4,alerts_enabled),
            frequency=COALESCE($5,frequency),
            unsubscribe_token=CASE WHEN $4 IS TRUE AND NOT alerts_enabled
                THEN $6 ELSE unsubscribe_token END,
            updated_at=now()
         WHERE id=$1 AND user_id=$2",
    )
    .bind(*id)
    .bind(user.id)
    .bind(body.name.as_deref().map(str::trim))
    .bind(body.alerts_enabled)
    .bind(body.frequency.as_deref())
    .bind(auth::random_token())
    .execute(pool.get_ref())
    .await;
    if let Err(sqlx::Error::Database(error)) = &result
        && error.constraint() == Some("saved_searches_one_name_per_person")
    {
        return Err(bad("You already have a saved search with that name"));
    }
    if result?.rows_affected() == 0 {
        return Err(bad("Saved search not found"));
    }
    Ok(HttpResponse::NoContent().finish())
}

pub async fn remove(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let result = sqlx::query("DELETE FROM saved_searches WHERE id=$1 AND user_id=$2")
        .bind(*id)
        .bind(user.id)
        .execute(pool.get_ref())
        .await?;
    if result.rows_affected() == 0 {
        return Err(bad("Saved search not found"));
    }
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct EmailPreference {
    email_saved_searches: bool,
}

/// The account-wide switch for saved-search email, alongside the per-search one.
pub async fn set_email_preference(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<EmailPreference>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    sqlx::query(
        "INSERT INTO notification_preferences(user_id,email_saved_searches)
         VALUES($1,$2)
         ON CONFLICT(user_id) DO UPDATE
            SET email_saved_searches=EXCLUDED.email_saved_searches,updated_at=now()",
    )
    .bind(user.id)
    .bind(body.email_saved_searches)
    .execute(pool.get_ref())
    .await?;
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct Unsubscribe {
    token: String,
}

/// Switch one search's alerts off from a link in an email.
///
/// Deliberately not behind sign-in: somebody who wants the email to stop must
/// be able to stop it without remembering a password. The token can do nothing
/// else, so it reveals nothing and destroys nothing, and an unknown token gets
/// the same answer as a known one so the endpoint cannot be used to test
/// whether a token exists.
pub async fn unsubscribe(
    pool: web::Data<PgPool>,
    body: web::Json<Unsubscribe>,
) -> Result<HttpResponse, ApiError> {
    let token = body.token.trim();
    if token.is_empty() || token.len() > 200 {
        return Ok(HttpResponse::Ok().json(json!({"stopped": true})));
    }
    sqlx::query(
        "UPDATE saved_searches SET alerts_enabled=false,updated_at=now()
         WHERE unsubscribe_token=$1 AND alerts_enabled",
    )
    .bind(token)
    .execute(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"stopped": true})))
}

/// Remove absent filters, so what is stored is only what was actually chosen.
fn prune(filters: Value) -> Value {
    match filters {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .filter(|(_, value)| !value.is_null())
                .collect(),
        ),
        other => other,
    }
}

/// One saved search that is due an alert.
pub struct Due {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: String,
    pub filters: Value,
    pub summary: String,
    pub watermark: chrono::DateTime<chrono::Utc>,
    pub unsubscribe_token: String,
}

/// Whether a check honours each search's chosen cadence.
#[derive(Clone, Copy, PartialEq)]
pub enum Cadence {
    /// The timer: only look at searches whose interval has elapsed.
    Respect,
    /// An operator pressing "run now": look at every enabled search. Safe to
    /// repeat, because a search that has nothing new reports nothing, and the
    /// watermark stops anything being reported twice.
    Ignore,
}

/// Saved searches whose owner wants alerts, and which are due a check.
pub async fn due(pool: &PgPool, batch: i64, cadence: Cadence) -> Result<Vec<Due>, sqlx::Error> {
    type Row = (
        Uuid,
        Uuid,
        String,
        Value,
        String,
        chrono::DateTime<chrono::Utc>,
        String,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT s.id,s.user_id,s.name,s.filters,s.summary,s.watermark,s.unsubscribe_token
         FROM saved_searches s
         JOIN users u ON u.id=s.user_id
         LEFT JOIN notification_preferences n ON n.user_id=s.user_id
         WHERE s.alerts_enabled
           AND u.is_active
           AND ($5
                OR s.last_alert_at IS NULL
                OR s.last_alert_at < now() - make_interval(hours => CASE s.frequency
                        WHEN 'hourly' THEN $2
                        WHEN 'weekly' THEN $3
                        ELSE $4 END))
         ORDER BY s.last_alert_at NULLS FIRST
         LIMIT $1",
    )
    .bind(batch)
    // Bound rather than written into the SQL so `frequency_hours` is the only
    // place the cadence is defined.
    .bind(frequency_hours("hourly"))
    .bind(frequency_hours("weekly"))
    .bind(frequency_hours("daily"))
    .bind(cadence == Cadence::Ignore)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(id, user_id, name, filters, summary, watermark, unsubscribe_token)| Due {
                id,
                user_id,
                name,
                filters,
                summary,
                watermark,
                unsubscribe_token,
            },
        )
        .collect())
}

/// Record that a search was checked, and how far it has now been reported.
pub async fn mark_checked(
    pool: &PgPool,
    id: Uuid,
    matched: usize,
    watermark: Option<chrono::DateTime<chrono::Utc>>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE saved_searches
         SET last_alert_at=now(),
             last_match_count=$2,
             -- Only moved when something was actually reported, so a listing
             -- published while the check was running is not skipped.
             watermark=COALESCE($3,watermark),
             updated_at=now()
         WHERE id=$1",
    )
    .bind(id)
    .bind(matched as i32)
    .bind(watermark)
    .execute(pool)
    .await?;
    Ok(())
}

/// Whether this person wants saved-search email at all.
pub async fn alert_email(pool: &PgPool, user_id: Uuid) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT u.email FROM users u
         LEFT JOIN notification_preferences n ON n.user_id=u.id
         WHERE u.id=$1 AND u.is_active AND COALESCE(n.email_saved_searches,true)",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
}

pub fn preview_limit() -> usize {
    PREVIEW_LISTINGS
}

/// Check one saved search and return what is new, newest first.
pub async fn new_matches(
    pool: &PgPool,
    search: &Due,
) -> Result<(Vec<Value>, Option<chrono::DateTime<chrono::Utc>>), ApiError> {
    let mut filters = filters_from_value(&search.filters)?;
    filters.published_after = Some(search.watermark);
    filters.sort = Some("newest".to_owned());
    // One more than is shown, so the alert can say "and 3 more" honestly.
    filters.limit = Some((PREVIEW_LISTINGS + 1) as i64);
    let page = crate::properties::repository::search(pool, &filters).await?;
    let found: Vec<Value> = page
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // The newest listing actually reported becomes the new watermark, rather
    // than the current time, so nothing published mid-check is lost.
    let newest = found
        .iter()
        .filter_map(|item| item.get("published_at").and_then(Value::as_str))
        .filter_map(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
        .map(|value| value.with_timezone(&chrono::Utc))
        .max();
    Ok((found, newest))
}

fn filters_from_value(filters: &Value) -> Result<Search, ApiError> {
    serde_json::from_value(filters.clone())
        .map_err(|_| bad("This saved search can no longer be read"))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/saved-searches", web::get().to(list))
        .route("/saved-searches", web::post().to(create))
        .route("/saved-searches/email", web::put().to(set_email_preference))
        .route("/saved-searches/unsubscribe", web::post().to(unsubscribe))
        .route("/saved-searches/{id}", web::patch().to(update))
        .route("/saved-searches/{id}", web::delete().to(remove));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paging_is_dropped_when_a_search_is_saved() {
        // A person saves the page they are looking at; the cursor and page size
        // in that URL are about their screen, not about what they want to watch.
        let filters =
            filters_from_query("?listing_type=rent&min_bedrooms=2&cursor=abc%7Cdef&limit=50")
                .unwrap();
        assert_eq!(filters.listing_type.as_deref(), Some("rent"));
        assert_eq!(filters.min_bedrooms, Some(2));
        assert!(filters.cursor.is_none());
        assert!(filters.limit.is_none());
        assert!(filters.published_after.is_none());
    }

    #[test]
    fn a_saved_search_cannot_smuggle_in_its_own_watermark() {
        // `published_after` is how an alert asks "what is new?". If it could be
        // set from the saved query, a crafted search would report the whole
        // catalogue on its first run.
        let filters = filters_from_query("published_after=1970-01-01T00:00:00Z").unwrap();
        assert!(filters.published_after.is_none());
    }

    #[test]
    fn an_unparseable_search_is_refused_when_saved_not_when_alerted() {
        assert!(filters_from_query("min_bedrooms=lots").is_err());
        assert!(filters_from_query(&"q=x&".repeat(600)).is_err());
    }

    #[test]
    fn a_summary_says_enough_to_recognise_which_search_fired() {
        let filters = json!({
            "listing_type": "rent",
            "property_type": "apartment",
            "min_bedrooms": 2,
            "max_price": 5_000_000,
        });
        assert_eq!(
            summarise(&filters),
            "2+ bedroom apartments to rent up to \u{20a6}5,000,000"
        );

        // Nothing chosen still reads as a sentence rather than as an empty string.
        assert_eq!(summarise(&json!({})), "properties");
        assert_eq!(
            summarise(&json!({"q": "Lekki", "listing_type": "sale"})),
            "properties for sale matching \u{201c}Lekki\u{201d}"
        );
    }

    #[test]
    fn a_saved_search_round_trips_to_a_link_the_site_can_open() {
        let filters = serde_json::to_value(
            filters_from_query("listing_type=rent&min_bedrooms=2&max_price=5000000").unwrap(),
        )
        .unwrap();
        let query = query_from_filters(&prune(filters));
        assert!(query.contains("listing_type=rent"));
        assert!(query.contains("min_bedrooms=2"));
        assert!(query.contains("max_price=5000000"));
        // Absent filters must not appear as empty parameters.
        assert!(!query.contains("city_id"));
        assert!(!query.contains("null"));
    }

    #[test]
    fn frequencies_are_bounded_and_default_to_the_gentler_cadence() {
        assert!(valid_frequency("hourly"));
        assert!(valid_frequency("daily"));
        assert!(valid_frequency("weekly"));
        assert!(!valid_frequency("instant"));
        assert_eq!(frequency_hours("hourly"), 1);
        assert_eq!(frequency_hours("daily"), 24);
        assert_eq!(frequency_hours("weekly"), 168);
        assert_eq!(frequency_hours("whenever"), 24);
    }
}
