//! Second-factor enrolment, console sign-in confirmation, and device review.

use super::access::{self, Capability};
use crate::{
    auth,
    email::EmailClient,
    error::{ApiError, bad},
    notifications, totp,
};
use actix_web::{HttpRequest, HttpResponse, http::StatusCode, web};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

const MAX_SECOND_FACTOR_FAILURES: i16 = 5;
const LOCKOUT_MINUTES: i64 = 15;

fn digest(value: &str) -> String {
    hex::encode(Sha256::digest(value.trim().as_bytes()))
}

fn recovery_code() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let encoded = hex::encode(bytes).to_uppercase();
    encoded
        .as_bytes()
        .chunks(4)
        .map(|chunk| String::from_utf8_lossy(chunk).to_string())
        .collect::<Vec<_>>()
        .join("-")
}

fn capabilities(level: access::Level) -> Value {
    json!({
        "view_operations": level.allows(Capability::ViewOperations),
        "moderate": level.allows(Capability::Moderate),
        "view_evidence": level.allows(Capability::ViewEvidence),
        "view_finance": level.allows(Capability::ViewFinance),
        "manage_finance": level.allows(Capability::ManageFinance),
        "manage_admins": level.allows(Capability::ManageAdmins),
        "view_full_audit": level.allows(Capability::ViewFullAudit),
    })
}

/// Who the console is talking to, and what it still needs from them. This is
/// the only console endpoint a member without a confirmed second factor can
/// usefully call, besides enrolment itself.
pub async fn session(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    let fresh = member.second_factor_at.is_some_and(|at| {
        Utc::now() - at
            < chrono::Duration::hours(
                std::env::var("ADMIN_SECOND_FACTOR_HOURS")
                    .ok()
                    .and_then(|value| value.parse().ok())
                    .filter(|value| (1..=24).contains(value))
                    .unwrap_or(12),
            )
    });
    Ok(HttpResponse::Ok().json(json!({
        "user": {
            "id": member.user.id,
            "email": member.user.email,
            "first_name": member.user.first_name,
            "last_name": member.user.last_name,
        },
        "level": member.level.as_str(),
        "capabilities": capabilities(member.level),
        "second_factor_enrolled": member.totp_confirmed,
        "second_factor_confirmed": fresh,
        "second_factor_at": member.second_factor_at,
    })))
}

/// Produce a secret for an authenticator application. Refused once a second
/// factor is already confirmed, so a stolen console session cannot quietly
/// replace the real owner's authenticator.
pub async fn begin_enrolment(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    if member.totp_confirmed {
        return Err(bad(
            "A second factor is already set up for this administrator account",
        ));
    }
    let secret = totp::generate_secret();
    sqlx::query(
        "UPDATE admin_members SET totp_secret=$1,updated_at=now()
         WHERE user_id=$2 AND revoked_at IS NULL AND totp_confirmed_at IS NULL",
    )
    .bind(&secret)
    .bind(member.user.id)
    .execute(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "secret": secret,
        "otpauth_url": totp::provisioning_uri(&secret, &member.user.email),
    })))
}

#[derive(Deserialize)]
pub struct Code {
    code: String,
}

/// Confirm enrolment and issue the single recovery code. The code is shown
/// once; only its hash is stored.
pub async fn confirm_enrolment(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<Code>,
) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    if member.totp_confirmed {
        return Err(bad(
            "A second factor is already set up for this administrator account",
        ));
    }
    let secret: Option<String> = sqlx::query_scalar(
        "SELECT totp_secret FROM admin_members WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(member.user.id)
    .fetch_optional(pool.get_ref())
    .await?
    .flatten();
    let secret = secret.ok_or_else(|| bad("Start the second-factor setup again"))?;
    if !totp::verify(&secret, &body.code) {
        return Err(bad("That code is not valid. Check your authenticator app."));
    }
    let recovery = recovery_code();
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE admin_members
         SET totp_confirmed_at=now(),recovery_code_hash=$1,recovery_code_used_at=NULL,
             second_factor_failures=0,second_factor_locked_until=NULL,updated_at=now()
         WHERE user_id=$2 AND revoked_at IS NULL AND totp_confirmed_at IS NULL",
    )
    .bind(digest(&recovery))
    .bind(member.user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE sessions SET second_factor_at=now() WHERE token_hash=$1")
        .bind(&member.session_token_hash)
        .execute(&mut *tx)
        .await?;
    // Written directly rather than through `access::record`, which requires an
    // already-confirmed administrator.
    sqlx::query(
        "INSERT INTO admin_audit_events
            (id,actor_id,actor_email,actor_level,action,target_type,target_id,detail,ip_prefix)
         VALUES($1,$2,$3,$4,'second_factor_enrolled','admin_member',$2,'{}'::jsonb,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(member.user.id)
    .bind(&member.user.email)
    .bind(member.level.as_str())
    .bind(&member.ip_prefix)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::Ok().json(json!({
        "recovery_code": recovery,
        "note": "Store this recovery code somewhere safe and private. It is shown only once and replaces your authenticator code if you lose your phone.",
    })))
}

#[derive(sqlx::FromRow)]
struct FactorState {
    totp_secret: Option<String>,
    recovery_code_hash: Option<String>,
    recovery_code_used_at: Option<DateTime<Utc>>,
    locked_until: Option<DateTime<Utc>>,
}

/// Confirm the second factor for this console session. Accepts an authenticator
/// code or the recovery code.
pub async fn confirm_second_factor(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email: web::Data<EmailClient>,
    body: web::Json<Code>,
) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    if !member.totp_confirmed {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            access::SECOND_FACTOR_ENROLMENT_REQUIRED,
        ));
    }
    let state: FactorState = sqlx::query_as(
        "SELECT totp_secret,recovery_code_hash,recovery_code_used_at,
                second_factor_locked_until AS locked_until
         FROM admin_members WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(member.user.id)
    .fetch_one(pool.get_ref())
    .await?;
    if state.locked_until.is_some_and(|until| until > Utc::now()) {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many incorrect codes. Try again shortly.",
        ));
    }
    let supplied = body.code.trim();
    let by_authenticator = state
        .totp_secret
        .as_deref()
        .is_some_and(|secret| totp::verify(secret, supplied));
    let by_recovery_code = !by_authenticator
        && state.recovery_code_used_at.is_none()
        && state
            .recovery_code_hash
            .as_deref()
            .is_some_and(|stored| stored == digest(supplied));
    if !by_authenticator && !by_recovery_code {
        sqlx::query(
            "UPDATE admin_members
             SET second_factor_failures=second_factor_failures+1,
                 second_factor_locked_until=CASE
                    WHEN second_factor_failures+1>=$2 THEN now()+make_interval(mins => $3)
                    ELSE second_factor_locked_until END,
                 updated_at=now()
             WHERE user_id=$1",
        )
        .bind(member.user.id)
        .bind(MAX_SECOND_FACTOR_FAILURES)
        .bind(LOCKOUT_MINUTES as i32)
        .execute(pool.get_ref())
        .await?;
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "That code is not valid.",
        ));
    }

    let agent = auth::user_agent(&req);
    let fingerprint = auth::device_fingerprint(agent.as_deref(), member.ip_prefix.as_deref());
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE admin_members
         SET second_factor_failures=0,second_factor_locked_until=NULL,
             recovery_code_used_at=CASE WHEN $2 THEN now() ELSE recovery_code_used_at END,
             updated_at=now()
         WHERE user_id=$1",
    )
    .bind(member.user.id)
    .bind(by_recovery_code)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE sessions SET second_factor_at=now(),last_seen_at=now(),user_agent=COALESCE($2,user_agent),ip_prefix=COALESCE($3,ip_prefix)
         WHERE token_hash=$1",
    )
    .bind(&member.session_token_hash)
    .bind(&agent)
    .bind(&member.ip_prefix)
    .execute(&mut *tx)
    .await?;
    let recognised: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM admin_known_devices WHERE user_id=$1 AND fingerprint=$2)",
    )
    .bind(member.user.id)
    .bind(&fingerprint)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO admin_known_devices(user_id,fingerprint,user_agent,ip_prefix)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(user_id,fingerprint) DO UPDATE SET last_seen_at=now()",
    )
    .bind(member.user.id)
    .bind(&fingerprint)
    .bind(&agent)
    .bind(&member.ip_prefix)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO admin_audit_events
            (id,actor_id,actor_email,actor_level,action,target_type,target_id,detail,ip_prefix)
         VALUES($1,$2,$3,$4,'console_second_factor_confirmed','admin_member',$2,$5,$6)",
    )
    .bind(Uuid::new_v4())
    .bind(member.user.id)
    .bind(&member.user.email)
    .bind(member.level.as_str())
    .bind(json!({
        "recognised_device": recognised,
        "used_recovery_code": by_recovery_code,
    }))
    .bind(&member.ip_prefix)
    .execute(&mut *tx)
    .await?;
    if !recognised || by_recovery_code {
        sqlx::query(
            "INSERT INTO notifications(id,user_id,kind,title,body,href)
             VALUES($1,$2,'admin_sign_in_alert','New administrator sign-in',$3,'/console/security')",
        )
        .bind(Uuid::new_v4())
        .bind(member.user.id)
        .bind(format!(
            "An administrator sign-in was confirmed from {}{}. If this was not you, revoke the session and change your password now.",
            member.ip_prefix.as_deref().unwrap_or("an unknown network"),
            if by_recovery_code {
                " using the recovery code"
            } else {
                " on a device NOMA has not seen before"
            }
        ))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    if (!recognised || by_recovery_code)
        && email.configured()
        && let Some(address) = notifications::activity_email(&pool, member.user.id).await?
        && let Err(error) = email
            .activity(
                &address,
                "New NOMA administrator sign-in",
                "An administrator sign-in was confirmed",
                &format!(
                    "A NOMA administrator sign-in was confirmed from {}. If this was not you, revoke the session and change your password now.",
                    member.ip_prefix.as_deref().unwrap_or("an unknown network")
                ),
                "/console/security",
            )
            .await
    {
        tracing::warn!(%error, user_id=%member.user.id, "Unable to deliver administrator sign-in alert");
    }
    Ok(HttpResponse::NoContent().finish())
}

/// Replace the recovery code. Requires a recently confirmed second factor.
pub async fn replace_recovery_code(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::ViewOperations).await?;
    let recovery = recovery_code();
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE admin_members SET recovery_code_hash=$1,recovery_code_used_at=NULL,updated_at=now()
         WHERE user_id=$2 AND revoked_at IS NULL",
    )
    .bind(digest(&recovery))
    .bind(admin.user.id)
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        "recovery_code_replaced",
        "admin_member",
        Some(admin.user.id),
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::Ok().json(json!({"recovery_code": recovery})))
}

/// Every signed-in device for the current administrator. `handle` is a short
/// prefix of the stored session hash: enough to revoke a specific session,
/// useless for authenticating as it.
pub async fn devices(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'handle',left(token_hash,16),
            'current',token_hash=$2,
            'user_agent',user_agent,
            'ip_prefix',ip_prefix,
            'second_factor_at',second_factor_at,
            'last_seen_at',last_seen_at,
            'created_at',created_at,
            'expires_at',expires_at
         )
         FROM sessions WHERE user_id=$1 AND expires_at>now()
         ORDER BY last_seen_at DESC",
    )
    .bind(member.user.id)
    .bind(&member.session_token_hash)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

pub async fn revoke_device(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    handle: web::Path<String>,
) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    let handle = handle.into_inner();
    if handle.len() != 16 || !handle.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(bad("Invalid device reference"));
    }
    let removed = sqlx::query("DELETE FROM sessions WHERE user_id=$1 AND left(token_hash,16)=$2")
        .bind(member.user.id)
        .bind(&handle)
        .execute(pool.get_ref())
        .await?;
    if removed.rows_affected() == 0 {
        return Err(bad("That device is already signed out"));
    }
    Ok(HttpResponse::NoContent().finish())
}

/// Sign out everywhere except here.
pub async fn revoke_other_devices(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    let removed = sqlx::query("DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2")
        .bind(member.user.id)
        .bind(&member.session_token_hash)
        .execute(pool.get_ref())
        .await?;
    Ok(HttpResponse::Ok().json(json!({"signed_out": removed.rows_affected()})))
}

/// Drop the second-factor confirmation without signing out of NOMA entirely.
pub async fn lock(req: HttpRequest, pool: web::Data<PgPool>) -> Result<HttpResponse, ApiError> {
    let member = access::member(&req, &pool).await?;
    sqlx::query("UPDATE sessions SET second_factor_at=NULL WHERE token_hash=$1")
        .bind(&member.session_token_hash)
        .execute(pool.get_ref())
        .await?;
    Ok(HttpResponse::NoContent().finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_codes_are_grouped_high_entropy_values() {
        let code = recovery_code();
        assert_eq!(code.len(), 39);
        assert_eq!(code.matches('-').count(), 7);
        assert_ne!(code, recovery_code());
    }

    #[test]
    fn recovery_code_hashes_ignore_surrounding_whitespace() {
        assert_eq!(digest("ABCD-1234"), digest("  ABCD-1234 "));
        assert_ne!(digest("ABCD-1234"), digest("ABCD-1235"));
    }
}
