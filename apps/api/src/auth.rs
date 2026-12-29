use crate::{
    email::EmailClient,
    error::{ApiError, bad, unauthorized},
    google_auth::{GoogleClaims, GoogleVerifier},
    security::ClientAddress,
};
use actix_web::{
    HttpRequest, HttpResponse,
    cookie::{Cookie, SameSite, time::Duration},
    http::StatusCode,
    web,
};
use argon2::{
    Argon2, PasswordHasher, PasswordVerifier,
    password_hash::{PasswordHash, SaltString, rand_core::OsRng},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use uuid::Uuid;

const SESSION_CLEANUP_BATCH: u64 = 1_000;
const SESSION_CLEANUP_BATCHES: usize = 10;
#[derive(Serialize, FromRow)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub phone: Option<String>,
    pub whatsapp: Option<String>,
    pub telegram: Option<String>,
    pub instagram: Option<String>,
    pub role: String,
    pub is_verified: bool,
    pub has_password: bool,
}
#[derive(Deserialize)]
pub struct Credentials {
    email: String,
    password: String,
    first_name: Option<String>,
    last_name: Option<String>,
    role: Option<String>,
}
fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// The stored identifier for the caller's session, used by the administrator
/// console to check second-factor freshness and to list signed-in devices.
pub fn session_token_hash(req: &HttpRequest) -> Option<String> {
    req.cookie("noma_session")
        .map(|cookie| hash_token(cookie.value()))
}

/// A coarse network identifier: the /24 of an IPv4 address or the /48 of an
/// IPv6 address. Enough to recognise a familiar network without retaining the
/// full address of everyone who signs in.
pub fn ip_prefix(req: &HttpRequest) -> Option<String> {
    let peer = req.peer_addr().map(|peer| peer.ip());
    let address = match req.app_data::<web::Data<ClientAddress>>() {
        Some(client) => client.resolve(req.headers(), peer)?,
        None => peer?,
    };
    match address {
        std::net::IpAddr::V4(address) => {
            let [a, b, c, _] = address.octets();
            Some(format!("{a}.{b}.{c}.0/24"))
        }
        std::net::IpAddr::V6(address) => {
            let groups = address.segments();
            Some(format!(
                "{:x}:{:x}:{:x}::/48",
                groups[0], groups[1], groups[2]
            ))
        }
    }
}

/// A truncated hash of the browser identification string. The console shows it
/// to help an owner recognise their own devices; the raw value is kept only for
/// the human-readable device label.
pub fn user_agent(req: &HttpRequest) -> Option<String> {
    req.headers()
        .get("user-agent")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.chars().take(300).collect())
}

pub fn device_fingerprint(user_agent: Option<&str>, ip_prefix: Option<&str>) -> String {
    hash_token(&format!(
        "{}|{}",
        user_agent.unwrap_or("unknown"),
        ip_prefix.unwrap_or("unknown")
    ))[..32]
        .to_owned()
}

pub(crate) fn random_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

async fn create_auth_token(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    purpose: &str,
    lifetime: &str,
) -> Result<String, ApiError> {
    let token = random_token();
    sqlx::query(
        "UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL",
    )
    .bind(user_id)
    .bind(purpose)
    .execute(&mut **tx)
    .await?;
    // Lifetime is selected internally and never accepts request input.
    let interval = match lifetime {
        "24 hours" => "24 hours",
        _ => "1 hour",
    };
    sqlx::query("INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES($1,$2,$3,now()+$4::interval)")
        .bind(hash_token(&token))
        .bind(user_id)
        .bind(purpose)
        .bind(interval)
        .execute(&mut **tx)
        .await?;
    Ok(token)
}

async fn password_hash(password: String) -> Result<String, ApiError> {
    web::block(move || {
        Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .map(|hash| hash.to_string())
    })
    .await
    .map_err(|_| bad("Unable to secure password"))?
    .map_err(|_| bad("Unable to secure password"))
}

async fn password_valid(hash: String, password: String) -> Result<bool, ApiError> {
    web::block(move || {
        PasswordHash::new(&hash)
            .map(|parsed| {
                Argon2::default()
                    .verify_password(password.as_bytes(), &parsed)
                    .is_ok()
            })
            .unwrap_or(false)
    })
    .await
    .map_err(|_| unauthorized())
}

async fn cleanup_expired_sessions(pool: &PgPool) -> Result<u64, sqlx::Error> {
    let mut deleted = 0;
    for _ in 0..SESSION_CLEANUP_BATCHES {
        let result = sqlx::query(
            "WITH expired AS (SELECT token_hash FROM sessions WHERE expires_at<=now() ORDER BY expires_at LIMIT $1) DELETE FROM sessions s USING expired WHERE s.token_hash=expired.token_hash",
        )
        .bind(SESSION_CLEANUP_BATCH as i64)
        .execute(pool)
        .await?;
        deleted += result.rows_affected();
        if result.rows_affected() < SESSION_CLEANUP_BATCH {
            break;
        }
    }
    sqlx::query(
        "DELETE FROM auth_tokens WHERE expires_at<=now() OR used_at<now()-interval '7 days'",
    )
    .execute(pool)
    .await?;
    Ok(deleted)
}

pub fn spawn_session_cleanup(pool: PgPool) {
    actix_web::rt::spawn(async move {
        let mut schedule = actix_web::rt::time::interval(std::time::Duration::from_secs(60 * 60));
        loop {
            schedule.tick().await;
            match cleanup_expired_sessions(&pool).await {
                Ok(deleted) if deleted > 0 => {
                    tracing::info!(deleted, "Expired sessions removed")
                }
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "Expired session cleanup failed"),
            }
        }
    });
}

pub async fn current(req: &HttpRequest, pool: &PgPool) -> Result<User, ApiError> {
    let token = req.cookie("noma_session").ok_or_else(unauthorized)?;
    let user=sqlx::query_as::<_,User>("SELECT u.id,u.email,u.first_name,u.last_name,u.phone,u.whatsapp,u.telegram,u.instagram,u.role,u.is_verified,(u.password_hash IS NOT NULL) AS has_password FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active").bind(hash_token(token.value())).fetch_optional(pool).await?.ok_or_else(unauthorized)?;
    Ok(user)
}

fn session_cookie(token: String) -> Cookie<'static> {
    Cookie::build("noma_session", token)
        .path("/")
        .http_only(true)
        .secure(std::env::var("COOKIE_SECURE").as_deref() != Ok("false"))
        .same_site(SameSite::Strict)
        .max_age(Duration::days(7))
        .finish()
}
async fn sign_in(req: &HttpRequest, pool: &PgPool, user: User) -> Result<HttpResponse, ApiError> {
    let token = random_token();
    let agent = user_agent(req);
    let network = ip_prefix(req);
    sqlx::query(
        "INSERT INTO sessions(token_hash,user_id,expires_at,user_agent,ip_prefix)
         VALUES($1,$2,now()+interval '7 days',$3,$4)",
    )
    .bind(hash_token(&token))
    .bind(user.id)
    .bind(&agent)
    .bind(&network)
    .execute(pool)
    .await?;
    Ok(HttpResponse::Ok().cookie(session_cookie(token)).json(user))
}
pub async fn register(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email_client: web::Data<EmailClient>,
    body: web::Json<Credentials>,
) -> Result<HttpResponse, ApiError> {
    let email = body.email.trim().to_lowercase();
    if !email.contains('@')
        || email.len() > 254
        || body.password.len() < 12
        || body.password.len() > 128
    {
        return Err(bad("Use a valid email and a password of 12–128 characters"));
    }
    let first = body.first_name.as_deref().unwrap_or("").trim();
    let last = body.last_name.as_deref().unwrap_or("").trim();
    if first.is_empty() || last.is_empty() || first.len() > 100 || last.len() > 100 {
        return Err(bad(
            "First and last names are required (maximum 100 characters)",
        ));
    }
    let role = body.role.as_deref().unwrap_or("user");
    if !["user", "agent"].contains(&role) {
        return Err(bad("Invalid account role"));
    }
    let hash = password_hash(body.password.clone()).await?;
    let mut tx = pool.begin().await?;
    let id = Uuid::new_v4();
    let user=sqlx::query_as::<_,User>("INSERT INTO users(id,email,password_hash,first_name,last_name,role) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,email,first_name,last_name,phone,whatsapp,telegram,instagram,role,is_verified,true AS has_password").bind(id).bind(email).bind(hash).bind(first).bind(last).bind(role).fetch_one(&mut *tx).await.map_err(|error| match &error {
        sqlx::Error::Database(database) if database.is_unique_violation() => ApiError(
            StatusCode::CONFLICT,
            "An account with this email already exists. Sign in instead, or reset your password.",
        ),
        _ => error.into(),
    })?;
    if role == "agent" {
        sqlx::query("INSERT INTO agent_profiles(id,user_id) VALUES($1,$2)")
            .bind(Uuid::new_v4())
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let verification = create_auth_token(&mut tx, id, "verify_email", "24 hours").await?;
    tx.commit().await?;
    if let Err(error) = email_client.verification(&user.email, &verification).await {
        tracing::warn!(%error, user_id=%user.id, "Verification email delivery failed");
    }
    sign_in(&req, &pool, user).await
}
/// One answer for an unknown email, a wrong password and an account that only
/// uses Google, so that it never reveals which emails have accounts.
fn wrong_credentials() -> ApiError {
    ApiError(
        StatusCode::UNAUTHORIZED,
        "That email and password don’t match a NOMA account. Check them and try again, or use Google if that’s how you joined.",
    )
}
pub async fn login(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<Credentials>,
) -> Result<HttpResponse, ApiError> {
    if body.password.len() > 128 {
        return Err(wrong_credentials());
    }
    let row = sqlx::query_as::<_, (Uuid, Option<String>)>(
        "SELECT id,password_hash FROM users WHERE email=$1 AND is_active",
    )
    .bind(body.email.trim().to_lowercase())
    .fetch_optional(pool.get_ref())
    .await?
    .ok_or_else(wrong_credentials)?;
    let valid = match row.1 {
        Some(hash) => password_valid(hash, body.password.clone()).await?,
        None => false,
    };
    if !valid {
        return Err(wrong_credentials());
    }
    let user = sqlx::query_as::<_, User>(
        "SELECT id,email,first_name,last_name,phone,whatsapp,telegram,instagram,role,is_verified,(password_hash IS NOT NULL) AS has_password FROM users WHERE id=$1",
    )
    .bind(row.0)
    .fetch_one(pool.get_ref())
    .await?;
    sign_in(&req, &pool, user).await
}
pub async fn me(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    Ok(HttpResponse::Ok().json(current(&req, &pool).await?))
}

#[derive(Deserialize)]
pub struct AccountProfile {
    first_name: String,
    last_name: String,
    phone: Option<String>,
    whatsapp: Option<String>,
    telegram: Option<String>,
    instagram: Option<String>,
}

fn optional_text(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn valid_phone(value: &str) -> bool {
    let digits = value
        .chars()
        .filter(|character| character.is_ascii_digit())
        .count();
    (7..=15).contains(&digits)
        && value.len() <= 30
        && value
            .chars()
            .all(|character| character.is_ascii_digit() || "+ -()".contains(character))
}

fn valid_handle(value: &str) -> bool {
    let handle = value.strip_prefix('@').unwrap_or(value);
    (2..=64).contains(&handle.len())
        && handle
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "_.".contains(character))
}

pub async fn update_profile(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<AccountProfile>,
) -> Result<HttpResponse, ApiError> {
    let user = current(&req, &pool).await?;
    let first = body.first_name.trim();
    let last = body.last_name.trim();
    if first.is_empty() || last.is_empty() || first.len() > 100 || last.len() > 100 {
        return Err(bad(
            "First and last names are required (maximum 100 characters)",
        ));
    }
    let phone = optional_text(&body.phone);
    let whatsapp = optional_text(&body.whatsapp);
    let telegram = optional_text(&body.telegram);
    let instagram = optional_text(&body.instagram);
    if phone.is_some_and(|value| !valid_phone(value))
        || whatsapp.is_some_and(|value| !valid_phone(value))
    {
        return Err(bad("Use valid phone and WhatsApp numbers"));
    }
    if telegram.is_some_and(|value| !valid_handle(value))
        || instagram.is_some_and(|value| !valid_handle(value))
    {
        return Err(bad("Use valid Telegram and Instagram handles"));
    }
    let updated = sqlx::query_as::<_, User>(
        "UPDATE users SET first_name=$1,last_name=$2,phone=$3,whatsapp=$4,telegram=$5,instagram=$6,updated_at=now() WHERE id=$7 RETURNING id,email,first_name,last_name,phone,whatsapp,telegram,instagram,role,is_verified,(password_hash IS NOT NULL) AS has_password",
    )
    .bind(first)
    .bind(last)
    .bind(phone)
    .bind(whatsapp)
    .bind(telegram)
    .bind(instagram)
    .bind(user.id)
    .fetch_one(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(updated))
}

#[derive(Deserialize)]
pub struct PasswordChange {
    current_password: String,
    new_password: String,
}

pub async fn change_password(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<PasswordChange>,
) -> Result<HttpResponse, ApiError> {
    let user = current(&req, &pool).await?;
    if !(12..=128).contains(&body.new_password.len()) {
        return Err(bad("New password must contain 12–128 characters"));
    }
    if body.current_password == body.new_password {
        return Err(bad("Choose a password you have not already used"));
    }
    let existing: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE id=$1")
            .bind(user.id)
            .fetch_one(pool.get_ref())
            .await?;
    if let Some(hash) = existing
        && !password_valid(hash, body.current_password.clone()).await?
    {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Current password is incorrect",
        ));
    }
    let replacement = password_hash(body.new_password.clone()).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2")
        .bind(replacement)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut cookie = session_cookie(String::new());
    cookie.make_removal();
    Ok(HttpResponse::NoContent().cookie(cookie).finish())
}

pub async fn export_account(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let user = current(&req, &pool).await?;
    let data: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'exported_at',now(),
            'account',to_jsonb(u)-'password_hash',
            'agent_profile',(SELECT to_jsonb(a) FROM agent_profiles a WHERE a.user_id=u.id),
            'properties',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at) FROM properties p WHERE p.agent_id=u.id),'[]'::jsonb),
            'favorites',COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.created_at) FROM favorites f WHERE f.user_id=u.id),'[]'::jsonb),
            'inquiries',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at) FROM inquiries i WHERE i.user_id=u.id),'[]'::jsonb),
            'inspections',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at) FROM inspections i WHERE i.seeker_id=u.id OR i.agent_id=u.id),'[]'::jsonb),
            'reviews_written',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at) FROM agent_reviews r WHERE r.reviewer_id=u.id),'[]'::jsonb),
            'billing',COALESCE((SELECT jsonb_agg(to_jsonb(b)-'checkout_url' ORDER BY b.created_at) FROM billing_purchases b WHERE b.user_id=u.id),'[]'::jsonb),
            'notifications',COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.created_at) FROM notifications n WHERE n.user_id=u.id),'[]'::jsonb)
         ) FROM users u WHERE u.id=$1",
    )
    .bind(user.id)
    .fetch_one(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(data))
}

#[derive(Deserialize)]
pub struct AccountClosure {
    confirmation: String,
    current_password: Option<String>,
}

pub async fn close_account(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<AccountClosure>,
) -> Result<HttpResponse, ApiError> {
    let user = current(&req, &pool).await?;
    if user.role == "admin" {
        return Err(bad(
            "Administrator accounts require a database-level access review",
        ));
    }
    if body.confirmation.trim() != "CLOSE MY ACCOUNT" {
        return Err(bad("Type CLOSE MY ACCOUNT to confirm"));
    }
    let existing: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE id=$1")
            .bind(user.id)
            .fetch_one(pool.get_ref())
            .await?;
    if let Some(hash) = existing {
        let supplied = body.current_password.clone().unwrap_or_default();
        if !password_valid(hash, supplied).await? {
            return Err(ApiError(
                StatusCode::UNAUTHORIZED,
                "Current password is incorrect",
            ));
        }
    }
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM auth_tokens WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_identities WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM notifications WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM favorites WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM saved_searches WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE inspection_location_shares
         SET stopped_at=now(),latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE user_id=$1 AND stopped_at IS NULL",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE properties SET status='suspended',is_verified=false,updated_at=now()
         WHERE agent_id=$1 AND status='active'",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE property_verification_applications
         SET status='withdrawn',reviewed_at=now()
         WHERE applicant_id=$1 AND status='pending'",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE agent_verification_applications
         SET status='withdrawn',reviewed_at=now()
         WHERE agent_id=$1 AND status='pending'",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO moderation_events(id,actor_id,target_id,target_type,action,reason)
         VALUES($1,$2,$2,'user','self_close','User requested account closure')",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    let anonymous_email = format!("closed+{}@users.invalid", user.id);
    sqlx::query(
        "UPDATE users SET email=$1,password_hash=NULL,first_name='Closed',last_name='Account',
            phone=NULL,whatsapp=NULL,telegram=NULL,instagram=NULL,is_verified=false,
            is_active=false,updated_at=now() WHERE id=$2",
    )
    .bind(anonymous_email)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut cookie = session_cookie(String::new());
    cookie.make_removal();
    Ok(HttpResponse::NoContent().cookie(cookie).finish())
}

#[derive(Deserialize)]
pub struct GoogleCredential {
    credential: String,
    role: Option<String>,
}

fn names(claims: &GoogleClaims) -> (String, String) {
    let first = claims.given_name.trim();
    let last = claims.family_name.trim();
    if !first.is_empty() {
        return (
            first.chars().take(100).collect(),
            last.chars().take(100).collect(),
        );
    }
    let mut parts = claims.name.split_whitespace();
    let fallback = claims.email.split('@').next().unwrap_or("NOMA user");
    let first = parts.next().unwrap_or(fallback).chars().take(100).collect();
    let last = parts
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect();
    (first, last)
}

/// Find the account for an email address its owner has just proved they hold,
/// and mark it verified.
///
/// Anyone can register with somebody else's address and a password of their
/// own. Until that address is verified, the password and any open session
/// belong to whoever typed them, not to the person who can read the inbox. So
/// when the real owner arrives, both are removed; otherwise the earlier
/// password would keep working on an account they now believe is theirs.
async fn claim_by_verified_email(
    tx: &mut Transaction<'_, Postgres>,
    email: &str,
) -> Result<Option<User>, ApiError> {
    let existing: Option<(Uuid, bool)> =
        sqlx::query_as("SELECT id,is_verified FROM users WHERE email=$1 AND is_active FOR UPDATE")
            .bind(email)
            .fetch_optional(&mut **tx)
            .await?;
    let Some((id, verified)) = existing else {
        return Ok(None);
    };
    if !verified {
        sqlx::query("DELETE FROM sessions WHERE user_id=$1")
            .bind(id)
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM auth_tokens WHERE user_id=$1")
            .bind(id)
            .execute(&mut **tx)
            .await?;
        sqlx::query("UPDATE users SET password_hash=NULL WHERE id=$1")
            .bind(id)
            .execute(&mut **tx)
            .await?;
    }
    let user = sqlx::query_as::<_, User>(
        "UPDATE users SET is_verified=true,updated_at=now() WHERE id=$1 RETURNING id,email,first_name,last_name,phone,whatsapp,telegram,instagram,role,is_verified,(password_hash IS NOT NULL) AS has_password",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(Some(user))
}

pub async fn google_sign_in(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    verifier: web::Data<GoogleVerifier>,
    body: web::Json<GoogleCredential>,
) -> Result<HttpResponse, ApiError> {
    let claims = verifier.verify(&body.credential).await?;
    let role = body.role.as_deref().unwrap_or("user");
    if !["user", "agent"].contains(&role) {
        return Err(bad("Invalid account role"));
    }
    let email = claims.email.trim().to_lowercase();
    let mut tx = pool.begin().await?;
    let existing_identity = sqlx::query_as::<_, User>(
        "SELECT u.id,u.email,u.first_name,u.last_name,u.phone,u.whatsapp,u.telegram,u.instagram,u.role,u.is_verified,(u.password_hash IS NOT NULL) AS has_password FROM users u JOIN user_identities i ON i.user_id=u.id WHERE i.provider='google' AND i.subject=$1 AND u.is_active",
    )
    .bind(&claims.sub)
    .fetch_optional(&mut *tx)
    .await?;
    let user = if let Some(user) = existing_identity {
        user
    } else if let Some(user) = claim_by_verified_email(&mut tx, &email).await? {
        let linked = sqlx::query_scalar::<_, String>(
            "SELECT subject FROM user_identities WHERE user_id=$1 AND provider='google'",
        )
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?;
        match linked {
            Some(subject) if subject != claims.sub => {
                return Err(bad("This email is linked to a different Google account"));
            }
            Some(_) => {}
            None => {
                sqlx::query("INSERT INTO user_identities(id,user_id,provider,subject) VALUES($1,$2,'google',$3)")
                    .bind(Uuid::new_v4())
                    .bind(user.id)
                    .bind(&claims.sub)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        user
    } else {
        let id = Uuid::new_v4();
        let (first, last) = names(&claims);
        let user = sqlx::query_as::<_, User>(
            "INSERT INTO users(id,email,password_hash,first_name,last_name,role,is_verified) VALUES($1,$2,NULL,$3,$4,$5,true) RETURNING id,email,first_name,last_name,phone,whatsapp,telegram,instagram,role,is_verified,false AS has_password",
        )
        .bind(id)
        .bind(&email)
        .bind(first)
        .bind(last)
        .bind(role)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO user_identities(id,user_id,provider,subject) VALUES($1,$2,'google',$3)",
        )
        .bind(Uuid::new_v4())
        .bind(id)
        .bind(&claims.sub)
        .execute(&mut *tx)
        .await?;
        if role == "agent" {
            sqlx::query("INSERT INTO agent_profiles(id,user_id) VALUES($1,$2)")
                .bind(Uuid::new_v4())
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        user
    };
    tx.commit().await?;
    sign_in(&req, &pool, user).await
}

#[derive(Serialize)]
struct Providers<'a> {
    google_client_id: Option<&'a str>,
    email: bool,
}

pub async fn providers(
    verifier: web::Data<GoogleVerifier>,
    email: web::Data<EmailClient>,
) -> HttpResponse {
    HttpResponse::Ok().json(Providers {
        google_client_id: verifier.client_id(),
        email: email.configured(),
    })
}

#[derive(Deserialize)]
pub struct EmailRequest {
    email: String,
}

pub async fn request_password_reset(
    pool: web::Data<PgPool>,
    email_client: web::Data<EmailClient>,
    body: web::Json<EmailRequest>,
) -> Result<HttpResponse, ApiError> {
    let email = body.email.trim().to_lowercase();
    if email.len() <= 254
        && email.contains('@')
        && let Some(id) = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM users WHERE email=$1 AND is_active AND password_hash IS NOT NULL",
        )
        .bind(&email)
        .fetch_optional(pool.get_ref())
        .await?
    {
        let mut tx = pool.begin().await?;
        let token = create_auth_token(&mut tx, id, "reset_password", "1 hour").await?;
        tx.commit().await?;
        if let Err(error) = email_client.password_reset(&email, &token).await {
            tracing::warn!(%error, user_id=%id, "Password reset email delivery failed");
        }
    }
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

pub async fn verify_email(
    pool: web::Data<PgPool>,
    body: web::Json<TokenBody>,
) -> Result<HttpResponse, ApiError> {
    let mut tx = pool.begin().await?;
    let user_id = sqlx::query_scalar::<_, Uuid>(
        "UPDATE auth_tokens SET used_at=now() WHERE token_hash=$1 AND purpose='verify_email' AND used_at IS NULL AND expires_at>now() RETURNING user_id",
    )
    .bind(hash_token(&body.token))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| bad("This verification link is invalid or has expired"))?;
    sqlx::query("UPDATE users SET is_verified=true,updated_at=now() WHERE id=$1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

pub async fn resend_verification(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email_client: web::Data<EmailClient>,
) -> Result<HttpResponse, ApiError> {
    let user = current(&req, &pool).await?;
    if !user.is_verified {
        let mut tx = pool.begin().await?;
        let token = create_auth_token(&mut tx, user.id, "verify_email", "24 hours").await?;
        tx.commit().await?;
        if let Err(error) = email_client.verification(&user.email, &token).await {
            tracing::warn!(%error, user_id=%user.id, "Verification email delivery failed");
            return Err(ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "We could not send the verification email. Please try again shortly.",
            ));
        }
    }
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct PasswordReset {
    token: String,
    new_password: String,
}

pub async fn reset_password(
    pool: web::Data<PgPool>,
    body: web::Json<PasswordReset>,
) -> Result<HttpResponse, ApiError> {
    if !(12..=128).contains(&body.new_password.len()) {
        return Err(bad("Password must contain 12–128 characters"));
    }
    let replacement = password_hash(body.new_password.clone()).await?;
    let mut tx = pool.begin().await?;
    let user_id = sqlx::query_scalar::<_, Uuid>(
        "UPDATE auth_tokens SET used_at=now() WHERE token_hash=$1 AND purpose='reset_password' AND used_at IS NULL AND expires_at>now() RETURNING user_id",
    )
    .bind(hash_token(&body.token))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| bad("This password reset link is invalid or has expired"))?;
    sqlx::query("UPDATE users SET password_hash=$1,is_verified=true,updated_at=now() WHERE id=$2")
        .bind(replacement)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}
pub async fn logout(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    if let Some(cookie) = req.cookie("noma_session") {
        sqlx::query("DELETE FROM sessions WHERE token_hash=$1")
            .bind(hash_token(cookie.value()))
            .execute(pool.get_ref())
            .await?;
    }
    let mut cookie = session_cookie(String::new());
    cookie.make_removal();
    Ok(HttpResponse::NoContent().cookie(cookie).finish())
}
pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/auth/providers", web::get().to(providers))
        .route("/auth/register", web::post().to(register))
        .route("/auth/login", web::post().to(login))
        .route("/auth/google", web::post().to(google_sign_in))
        .route("/auth/verify-email", web::post().to(verify_email))
        .route(
            "/auth/verify-email/resend",
            web::post().to(resend_verification),
        )
        .route(
            "/auth/password/forgot",
            web::post().to(request_password_reset),
        )
        .route("/auth/password/reset", web::post().to(reset_password))
        .route("/auth/me", web::get().to(me))
        .route("/auth/logout", web::post().to(logout))
        .route("/account/profile", web::put().to(update_profile))
        .route("/account/password", web::put().to(change_password))
        .route("/account/export", web::get().to(export_account))
        .route("/account", web::delete().to(close_account));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs PostgreSQL, so it is run by the integration job with
    /// `cargo test -- --ignored` and `TEST_DATABASE_URL` set.
    #[actix_web::test]
    #[ignore = "needs TEST_DATABASE_URL"]
    async fn proving_an_email_address_evicts_whoever_registered_it_first() {
        let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
        assert!(url.contains("/noma_test"), "use the isolated test database");
        let pool = PgPool::connect(&url).await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        for verified in [false, true] {
            let id = Uuid::new_v4();
            let email = format!("{id}@example.test");
            sqlx::query(
                "INSERT INTO users(id,email,password_hash,first_name,last_name,role,is_verified)
                 VALUES($1,$2,'chosen-by-whoever-registered','A','B','user',$3)",
            )
            .bind(id)
            .bind(&email)
            .bind(verified)
            .execute(&mut *tx)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO sessions(token_hash,user_id,expires_at)
                 VALUES($1,$2,now()+interval '1 day')",
            )
            .bind(hash_token(&random_token()))
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();

            let claimed = claim_by_verified_email(&mut tx, &email)
                .await
                .unwrap()
                .expect("the account is found");
            let sessions: i64 =
                sqlx::query_scalar("SELECT count(*) FROM sessions WHERE user_id=$1")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await
                    .unwrap();
            assert!(claimed.is_verified);
            // An account that was already verified keeps its password and its
            // sessions: the same person is simply adding Google.
            assert_eq!(claimed.has_password, verified);
            assert_eq!(sessions, i64::from(verified));
        }
        tx.rollback().await.unwrap();
    }
}
