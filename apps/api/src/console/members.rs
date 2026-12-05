//! Owner-controlled administrator invitations and access levels.
//!
//! Access is granted to a named individual account, never to a shared link. An
//! invitation is bound to one email address, expires, can be revoked before it
//! is used, and can only be claimed by a signed-in account whose own verified
//! email matches it.

use super::access::{self, Capability, Level};
use crate::{
    auth,
    email::EmailClient,
    error::{ApiError, bad},
};
use actix_web::{HttpRequest, HttpResponse, http::StatusCode, web};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

const INVITATION_HOURS: i64 = 72;

fn digest(value: &str) -> String {
    hex::encode(Sha256::digest(value.trim().as_bytes()))
}

fn invitation_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub async fn list_members(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require(&req, &pool, Capability::ManageAdmins).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'user_id',m.user_id,
            'name',u.first_name || ' ' || u.last_name,
            'email',u.email,
            'level',m.level,
            'second_factor_enrolled',m.totp_confirmed_at IS NOT NULL,
            'invited_by',(SELECT i.email FROM users i WHERE i.id=m.invited_by),
            'revoked_at',m.revoked_at,
            'is_you',m.user_id=$1,
            'active_sessions',(SELECT count(*) FROM sessions s WHERE s.user_id=m.user_id AND s.expires_at>now()),
            'last_seen_at',(SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id=m.user_id),
            'created_at',m.created_at
         )
         FROM admin_members m JOIN users u ON u.id=m.user_id
         ORDER BY m.revoked_at NULLS FIRST,m.created_at",
    )
    .bind(admin.user.id)
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

#[derive(Deserialize)]
pub struct MemberChange {
    action: String,
    level: Option<String>,
    reason: String,
}

pub async fn change_member(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
    body: web::Json<MemberChange>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::ManageAdmins).await?;
    if !(5..=500).contains(&body.reason.trim().len()) {
        return Err(bad("Record a reason of 5–500 characters for this change"));
    }
    if admin.user.id == *id {
        return Err(bad(
            "Ask another owner to change or revoke your own administrator access",
        ));
    }
    let mut tx = pool.begin().await?;
    let current: Option<(String, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as("SELECT level,revoked_at FROM admin_members WHERE user_id=$1 FOR UPDATE")
            .bind(*id)
            .fetch_optional(&mut *tx)
            .await?;
    let (current_level, revoked_at) =
        current.ok_or(ApiError(StatusCode::NOT_FOUND, "Administrator not found"))?;

    match body.action.as_str() {
        "revoke" => {
            if revoked_at.is_some() {
                return Err(bad("That administrator access is already revoked"));
            }
            if current_level == "owner" && remaining_owners(&mut tx, *id).await? == 0 {
                return Err(bad(
                    "NOMA must keep at least one owner. Appoint another owner first.",
                ));
            }
            sqlx::query(
                "UPDATE admin_members
                 SET revoked_at=now(),revoked_by=$2,totp_secret=NULL,totp_confirmed_at=NULL,
                     recovery_code_hash=NULL,updated_at=now()
                 WHERE user_id=$1",
            )
            .bind(*id)
            .bind(admin.user.id)
            .execute(&mut *tx)
            .await?;
            // Revoking administrator access ends every session that account
            // holds, so the console closes immediately rather than at expiry.
            sqlx::query("DELETE FROM sessions WHERE user_id=$1")
                .bind(*id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "UPDATE users SET role='user',updated_at=now() WHERE id=$1 AND role='admin'",
            )
            .bind(*id)
            .execute(&mut *tx)
            .await?;
        }
        "restore" => {
            if revoked_at.is_none() {
                return Err(bad("That administrator access is already active"));
            }
            let level = body
                .level
                .as_deref()
                .and_then(Level::parse)
                .ok_or_else(|| bad("Choose a valid access level"))?;
            sqlx::query(
                "UPDATE admin_members
                 SET revoked_at=NULL,revoked_by=NULL,level=$2,invited_by=$3,updated_at=now()
                 WHERE user_id=$1",
            )
            .bind(*id)
            .bind(level.as_str())
            .bind(admin.user.id)
            .execute(&mut *tx)
            .await?;
            sqlx::query("UPDATE users SET role='admin',updated_at=now() WHERE id=$1")
                .bind(*id)
                .execute(&mut *tx)
                .await?;
        }
        "level" => {
            if revoked_at.is_some() {
                return Err(bad("Restore that administrator before changing the level"));
            }
            let level = body
                .level
                .as_deref()
                .and_then(Level::parse)
                .ok_or_else(|| bad("Choose a valid access level"))?;
            if level.as_str() == current_level {
                return Err(bad("That administrator already has this access level"));
            }
            if current_level == "owner" && remaining_owners(&mut tx, *id).await? == 0 {
                return Err(bad(
                    "NOMA must keep at least one owner. Appoint another owner first.",
                ));
            }
            sqlx::query("UPDATE admin_members SET level=$2,updated_at=now() WHERE user_id=$1")
                .bind(*id)
                .bind(level.as_str())
                .execute(&mut *tx)
                .await?;
            // A level change takes effect on the next console request, but the
            // second factor is re-asked for so the change is visible.
            sqlx::query("UPDATE sessions SET second_factor_at=NULL WHERE user_id=$1")
                .bind(*id)
                .execute(&mut *tx)
                .await?;
        }
        _ => return Err(bad("Invalid administrator action")),
    }
    access::record(
        &mut *tx,
        &admin,
        &format!("admin_{}", body.action),
        "admin_member",
        Some(*id),
        json!({
            "from_level": current_level,
            "to_level": body.level,
            "reason": body.reason.trim(),
        }),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

async fn remaining_owners(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    excluding: Uuid,
) -> Result<i64, ApiError> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM admin_members
         WHERE level='owner' AND revoked_at IS NULL AND user_id<>$1",
    )
    .bind(excluding)
    .fetch_one(&mut **tx)
    .await?;
    Ok(count)
}

pub async fn list_invitations(
    req: HttpRequest,
    pool: web::Data<PgPool>,
) -> Result<HttpResponse, ApiError> {
    access::require(&req, &pool, Capability::ManageAdmins).await?;
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',i.id,'email',i.email,'level',i.level,'note',i.note,
            'invited_by',(SELECT u.email FROM users u WHERE u.id=i.invited_by),
            'expires_at',i.expires_at,'accepted_at',i.accepted_at,'revoked_at',i.revoked_at,
            'state',CASE
                WHEN i.accepted_at IS NOT NULL THEN 'accepted'
                WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                WHEN i.expires_at<=now() THEN 'expired'
                ELSE 'open' END,
            'created_at',i.created_at
         )
         FROM admin_invitations i
         ORDER BY i.created_at DESC LIMIT 200",
    )
    .fetch_all(pool.get_ref())
    .await?;
    Ok(HttpResponse::Ok().json(json!({"data": data})))
}

#[derive(Deserialize)]
pub struct Invitation {
    email: String,
    level: String,
    note: Option<String>,
}

pub async fn invite(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    email_client: web::Data<EmailClient>,
    body: web::Json<Invitation>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::ManageAdmins).await?;
    let email = body.email.trim().to_lowercase();
    if !email.contains('@') || email.len() > 254 || email.len() < 3 {
        return Err(bad(
            "Enter the email address of the person you are inviting",
        ));
    }
    let level = Level::parse(&body.level).ok_or_else(|| bad("Choose a valid access level"))?;
    let note = body
        .note
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if note.is_some_and(|value| value.len() > 500) {
        return Err(bad("Keep the invitation note under 500 characters"));
    }
    let already: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM admin_members m JOIN users u ON u.id=m.user_id
            WHERE u.email=$1 AND m.revoked_at IS NULL)",
    )
    .bind(&email)
    .fetch_one(pool.get_ref())
    .await?;
    if already {
        return Err(bad("That person already has administrator access"));
    }
    let token = invitation_token();
    let id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    // Replace any earlier open invitation to the same address so only one link
    // is ever live for one person.
    sqlx::query(
        "UPDATE admin_invitations SET revoked_at=now(),revoked_by=$2
         WHERE email=$1 AND accepted_at IS NULL AND revoked_at IS NULL",
    )
    .bind(&email)
    .bind(admin.user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO admin_invitations(id,email,level,token_hash,note,invited_by,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(hours => $7))",
    )
    .bind(id)
    .bind(&email)
    .bind(level.as_str())
    .bind(digest(&token))
    .bind(note)
    .bind(admin.user.id)
    .bind(INVITATION_HOURS as i32)
    .execute(&mut *tx)
    .await?;
    access::record(
        &mut *tx,
        &admin,
        "admin_invited",
        "admin_invitation",
        Some(id),
        json!({"email": email, "level": level.as_str(), "note": note}),
    )
    .await?;
    tx.commit().await?;

    let delivered = match email_client
        .admin_invitation(&email, &token, level.as_str())
        .await
    {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, invitation=%id, "Administrator invitation email was not delivered");
            false
        }
    };
    Ok(HttpResponse::Created().json(json!({
        "id": id,
        "email": email,
        "level": level.as_str(),
        "emailed": delivered,
        // Returned once so an owner can pass the link on privately when email
        // delivery is not configured. It is never stored in readable form.
        "token": token,
        "expires_in_hours": INVITATION_HOURS,
    })))
}

pub async fn revoke_invitation(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    id: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require_fresh(&req, &pool, Capability::ManageAdmins).await?;
    let mut tx = pool.begin().await?;
    let changed = sqlx::query(
        "UPDATE admin_invitations SET revoked_at=now(),revoked_by=$2
         WHERE id=$1 AND accepted_at IS NULL AND revoked_at IS NULL",
    )
    .bind(*id)
    .bind(admin.user.id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(bad("That invitation is no longer open"));
    }
    access::record(
        &mut *tx,
        &admin,
        "admin_invitation_revoked",
        "admin_invitation",
        Some(*id),
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::NoContent().finish())
}

#[derive(Deserialize)]
pub struct Acceptance {
    token: String,
}

/// Claim an invitation. The caller must already be signed in to the NOMA
/// account that owns the invited email address, and that email must be
/// verified, so an invitation cannot create access for an unproven identity.
pub async fn accept(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    body: web::Json<Acceptance>,
) -> Result<HttpResponse, ApiError> {
    let user = auth::current(&req, &pool).await?;
    let mut tx = pool.begin().await?;
    let invitation: Option<(Uuid, String, String, Uuid)> = sqlx::query_as(
        "SELECT id,email,level,invited_by FROM admin_invitations
         WHERE token_hash=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()
         FOR UPDATE",
    )
    .bind(digest(&body.token))
    .fetch_optional(&mut *tx)
    .await?;
    let (id, email, level, invited_by) =
        invitation.ok_or_else(|| bad("This invitation is invalid, used, or has expired"))?;
    if email != user.email.to_lowercase() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "This invitation belongs to a different email address",
        ));
    }
    if !user.is_verified {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Verify your email address before accepting administrator access",
        ));
    }
    sqlx::query(
        "INSERT INTO admin_members(user_id,level,invited_by) VALUES($1,$2,$3)
         ON CONFLICT(user_id) DO UPDATE SET
            level=EXCLUDED.level,invited_by=EXCLUDED.invited_by,
            revoked_at=NULL,revoked_by=NULL,updated_at=now()",
    )
    .bind(user.id)
    .bind(&level)
    .bind(invited_by)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET role='admin',updated_at=now() WHERE id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE admin_invitations SET accepted_at=now(),accepted_by=$2 WHERE id=$1")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    // The new administrator still has to set up a second factor before the
    // console will answer anything.
    sqlx::query("UPDATE sessions SET second_factor_at=NULL WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO admin_audit_events
            (id,actor_id,actor_email,actor_level,action,target_type,target_id,detail,ip_prefix)
         VALUES($1,$2,$3,$4,'admin_invitation_accepted','admin_invitation',$5,$6,$7)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(&user.email)
    .bind(&level)
    .bind(id)
    .bind(json!({"level": level}))
    .bind(auth::ip_prefix(&req))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO notifications(id,user_id,kind,title,body,href)
         VALUES($1,$2,'admin_access_granted','Administrator access granted',$3,'/console')",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(format!(
        "You now have {level} access to the NOMA console. Set up a second factor to continue."
    ))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(HttpResponse::Ok().json(json!({"level": level})))
}

/// The complete administrative history. An owner sees everything; any other
/// level sees only its own actions.
pub async fn audit(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    page: web::Query<crate::pagination::Page>,
) -> Result<HttpResponse, ApiError> {
    let admin = access::require(&req, &pool, Capability::ViewOperations).await?;
    let everything = admin.level.allows(Capability::ViewFullAudit);
    let limit = page.limit();
    let cursor = page.decoded_cursor()?;
    let mut query: sqlx::QueryBuilder<sqlx::Postgres> = sqlx::QueryBuilder::new(
        "SELECT jsonb_build_object(
            'id',e.id,'actor',e.actor_email,'level',e.actor_level,'action',e.action,
            'target_type',e.target_type,'target_id',e.target_id,'detail',e.detail,
            'ip_prefix',e.ip_prefix,'created_at',e.created_at
         ) FROM admin_audit_events e WHERE true",
    );
    if !everything {
        query.push(" AND e.actor_id=").push_bind(admin.user.id);
    }
    if let Some((created_at, id)) = cursor {
        query
            .push(" AND (e.created_at,e.id)<(")
            .push_bind(created_at)
            .push(",")
            .push_bind(id)
            .push(")");
    }
    query
        .push(" ORDER BY e.created_at DESC,e.id DESC LIMIT ")
        .push_bind(limit + 1);
    let mut data: Vec<Value> = query.build_query_scalar().fetch_all(pool.get_ref()).await?;
    let more = data.len() > limit as usize;
    data.truncate(limit as usize);
    let next_cursor = if more {
        data.last().and_then(|item| {
            Some(crate::pagination::cursor(
                item["created_at"].as_str()?,
                item["id"].as_str()?,
            ))
        })
    } else {
        None
    };
    Ok(HttpResponse::Ok().json(json!({
        "data": data,
        "next_cursor": next_cursor,
        "scope": if everything { "all" } else { "own" },
    })))
}
