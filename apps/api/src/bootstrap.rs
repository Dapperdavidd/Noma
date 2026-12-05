//! Creating the very first console owner.
//!
//! A fresh database has no administrators, and the console only grants access
//! to a member of `admin_members`. Without this there would be no way in except
//! a hand-written SQL statement against production.
//!
//! The bootstrap is deliberately narrow:
//!
//! * It acts only when there is no active owner at all. Once one exists, the
//!   setting is ignored, so it cannot be used later to add a second owner or to
//!   take an existing one over.
//! * It never creates an account. The person signs up through NOMA like anyone
//!   else; this only grants owner access to an account that already exists and
//!   has a verified email address.
//! * It grants nothing beyond membership. The new owner still has to enrol a
//!   second factor before the console answers anything.
//! * It writes to the administrative record, so the first grant is as
//!   accountable as every later one.

use sqlx::PgPool;
use uuid::Uuid;

/// The outcome, so the caller can log something true rather than guessing.
pub enum Outcome {
    NotRequested,
    AlreadyHasOwner,
    AccountMissing,
    AccountUnverified,
    Granted(Uuid),
}

pub async fn ensure_first_owner(pool: &PgPool) -> Result<Outcome, sqlx::Error> {
    let Some(email) = std::env::var("CONSOLE_OWNER_EMAIL")
        .ok()
        .map(|value| value.trim().to_lowercase())
        .filter(|value| value.contains('@') && value.len() <= 254)
    else {
        return Ok(Outcome::NotRequested);
    };

    let mut tx = pool.begin().await?;
    // Lock the table for this check so two instances starting together cannot
    // both decide they are the one creating the first owner.
    sqlx::query("LOCK TABLE admin_members IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let owners: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM admin_members WHERE level='owner' AND revoked_at IS NULL",
    )
    .fetch_one(&mut *tx)
    .await?;
    if owners > 0 {
        return Ok(Outcome::AlreadyHasOwner);
    }

    let account: Option<(Uuid, bool)> =
        sqlx::query_as("SELECT id,is_verified FROM users WHERE email=$1 AND is_active")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((user_id, verified)) = account else {
        return Ok(Outcome::AccountMissing);
    };
    if !verified {
        return Ok(Outcome::AccountUnverified);
    }

    sqlx::query(
        "INSERT INTO admin_members(user_id,level) VALUES($1,'owner')
         ON CONFLICT(user_id) DO UPDATE SET level='owner',revoked_at=NULL,revoked_by=NULL,updated_at=now()",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET role='admin',updated_at=now() WHERE id=$1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO admin_audit_events
            (id,actor_id,actor_email,actor_level,action,target_type,target_id,detail)
         VALUES($1,$2,$3,'owner','first_owner_granted','admin_member',$2,$4)",
    )
    .bind(Uuid::new_v4())
    .bind(user_id)
    .bind(&email)
    .bind(serde_json::json!({
        "reason": "Granted from CONSOLE_OWNER_EMAIL because no owner existed.",
    }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Outcome::Granted(user_id))
}

pub async fn run(pool: &PgPool) {
    match ensure_first_owner(pool).await {
        Ok(Outcome::NotRequested) | Ok(Outcome::AlreadyHasOwner) => {}
        Ok(Outcome::AccountMissing) => tracing::warn!(
            "CONSOLE_OWNER_EMAIL is set but no active NOMA account has that address. \
             Sign up with it first, verify the address, then restart."
        ),
        Ok(Outcome::AccountUnverified) => tracing::warn!(
            "CONSOLE_OWNER_EMAIL matches an account whose email is not verified. \
             Verify it, then restart."
        ),
        Ok(Outcome::Granted(user_id)) => tracing::warn!(
            %user_id,
            "Owner access granted to CONSOLE_OWNER_EMAIL because no owner existed. \
             Remove the setting once you have signed in and enrolled a second factor."
        ),
        Err(error) => tracing::error!(%error, "First-owner bootstrap failed"),
    }
}
