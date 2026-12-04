//! Authorisation for the private administrator console.
//!
//! Two rules hold for every console request, without exception:
//!
//! 1. The address of the console grants nothing. Membership is read from
//!    `admin_members` on the server for each request, so a direct API call that
//!    skips the console pages is checked exactly like a call from them.
//! 2. A caller who is not a current member is told only that the resource was
//!    not found. The console does not confirm its own existence to anyone else.

use crate::{auth, error::ApiError};
use actix_web::{HttpRequest, http::StatusCode};
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// Returned to anyone who is not a current member, whatever they asked for.
pub fn hidden() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Not found")
}

pub const SECOND_FACTOR_REQUIRED: &str = "Administrator second factor required";
pub const SECOND_FACTOR_ENROLMENT_REQUIRED: &str =
    "Set up an administrator second factor to continue";
pub const REAUTHENTICATION_REQUIRED: &str =
    "Confirm your second factor again to complete this action";

fn hours(name: &str, fallback: i64, limit: i64) -> Duration {
    Duration::hours(
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|value| (1..=limit).contains(value))
            .unwrap_or(fallback),
    )
}

/// How long a confirmed second factor keeps a console session usable. Much
/// shorter than the seven-day public session cookie.
fn session_window() -> Duration {
    hours("ADMIN_SECOND_FACTOR_HOURS", 12, 24)
}

/// How recently the second factor must have been confirmed for a sensitive
/// action: granting access, issuing a refund, or opening evidence documents.
fn reauthentication_window() -> Duration {
    Duration::minutes(
        std::env::var("ADMIN_REAUTH_MINUTES")
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|value| (1..=240).contains(value))
            .unwrap_or(15),
    )
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Owner,
    Moderation,
    Finance,
    ReadOnly,
}

impl Level {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "owner" => Some(Self::Owner),
            "moderation" => Some(Self::Moderation),
            "finance" => Some(Self::Finance),
            "read_only" => Some(Self::ReadOnly),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Moderation => "moderation",
            Self::Finance => "finance",
            Self::ReadOnly => "read_only",
        }
    }

    pub fn allows(self, capability: Capability) -> bool {
        match capability {
            // Every level may read the operational overview.
            Capability::ViewOperations => true,
            Capability::Moderate | Capability::ViewEvidence => {
                matches!(self, Self::Owner | Self::Moderation)
            }
            Capability::ViewFinance => matches!(self, Self::Owner | Self::Finance),
            Capability::ManageFinance => matches!(self, Self::Owner | Self::Finance),
            Capability::ManageAdmins | Capability::ViewFullAudit => matches!(self, Self::Owner),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Capability {
    /// Read dashboards, queues and service health.
    ViewOperations,
    /// Act on listings, agents, reports and user accounts.
    Moderate,
    /// Open identity and ownership evidence submitted for verification.
    ViewEvidence,
    /// Read revenue, purchases and refunds.
    ViewFinance,
    /// Record refunds and other financial corrections.
    ManageFinance,
    /// Invite, re-level and revoke administrators.
    ManageAdmins,
    /// Read the complete administrative audit history.
    ViewFullAudit,
}

/// A member row, with no requirement that the second factor is set up yet.
/// Used by the enrolment endpoints and nothing else.
pub struct Member {
    pub user: auth::User,
    pub level: Level,
    pub session_token_hash: String,
    pub totp_confirmed: bool,
    pub second_factor_at: Option<DateTime<Utc>>,
    pub ip_prefix: Option<String>,
}

/// A member whose second factor is confirmed and currently fresh.
pub struct Admin {
    pub user: auth::User,
    pub level: Level,
    pub second_factor_at: DateTime<Utc>,
    pub ip_prefix: Option<String>,
}

#[derive(sqlx::FromRow)]
struct MemberRow {
    level: String,
    totp_confirmed: bool,
    second_factor_at: Option<DateTime<Utc>>,
}

pub async fn member(req: &HttpRequest, pool: &PgPool) -> Result<Member, ApiError> {
    // An unauthenticated caller is told the same thing as a signed-in
    // non-member: nothing about the console.
    let user = auth::current(req, pool).await.map_err(|_| hidden())?;
    let session_token_hash = auth::session_token_hash(req).ok_or_else(hidden)?;
    let row: Option<MemberRow> = sqlx::query_as(
        "SELECT m.level,
                (m.totp_confirmed_at IS NOT NULL) AS totp_confirmed,
                s.second_factor_at
         FROM admin_members m
         JOIN sessions s ON s.token_hash=$2
         WHERE m.user_id=$1 AND m.revoked_at IS NULL AND s.user_id=$1 AND s.expires_at>now()",
    )
    .bind(user.id)
    .bind(&session_token_hash)
    .fetch_optional(pool)
    .await?;
    let row = row.ok_or_else(hidden)?;
    let level = Level::parse(&row.level).ok_or_else(hidden)?;
    // Keep the device list meaningful without writing on every single read.
    sqlx::query(
        "UPDATE sessions SET last_seen_at=now()
         WHERE token_hash=$1 AND last_seen_at<now()-interval '1 minute'",
    )
    .bind(&session_token_hash)
    .execute(pool)
    .await?;
    Ok(Member {
        user,
        level,
        session_token_hash,
        totp_confirmed: row.totp_confirmed,
        second_factor_at: row.second_factor_at,
        ip_prefix: auth::ip_prefix(req),
    })
}

pub async fn require(
    req: &HttpRequest,
    pool: &PgPool,
    capability: Capability,
) -> Result<Admin, ApiError> {
    let member = member(req, pool).await?;
    if !member.totp_confirmed {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            SECOND_FACTOR_ENROLMENT_REQUIRED,
        ));
    }
    let confirmed = member
        .second_factor_at
        .filter(|at| Utc::now() - *at < session_window())
        .ok_or(ApiError(StatusCode::FORBIDDEN, SECOND_FACTOR_REQUIRED))?;
    if !member.level.allows(capability) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Your administrator access level does not allow this action",
        ));
    }
    Ok(Admin {
        user: member.user,
        level: member.level,
        second_factor_at: confirmed,
        ip_prefix: member.ip_prefix,
    })
}

/// As [`require`], and additionally insists the second factor was confirmed in
/// the last few minutes.
pub async fn require_fresh(
    req: &HttpRequest,
    pool: &PgPool,
    capability: Capability,
) -> Result<Admin, ApiError> {
    let admin = require(req, pool, capability).await?;
    if Utc::now() - admin.second_factor_at >= reauthentication_window() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            REAUTHENTICATION_REQUIRED,
        ));
    }
    Ok(admin)
}

/// Append one entry to the administrative history.
///
/// `admin_audit_events` rejects updates and deletes at the database level, so a
/// recorded action cannot later be edited away through the application.
pub async fn record(
    executor: impl sqlx::PgExecutor<'_>,
    admin: &Admin,
    action: &str,
    target_type: &str,
    target_id: Option<Uuid>,
    detail: Value,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO admin_audit_events
            (id,actor_id,actor_email,actor_level,action,target_type,target_id,detail,ip_prefix)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(Uuid::new_v4())
    .bind(admin.user.id)
    .bind(&admin.user.email)
    .bind(admin.level.as_str())
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(detail)
    .bind(&admin.ip_prefix)
    .execute(executor)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_round_trip_through_their_stored_names() {
        for level in [
            Level::Owner,
            Level::Moderation,
            Level::Finance,
            Level::ReadOnly,
        ] {
            assert_eq!(Level::parse(level.as_str()), Some(level));
        }
        assert_eq!(Level::parse("superuser"), None);
        assert_eq!(Level::parse(""), None);
    }

    #[test]
    fn only_an_owner_can_manage_administrators() {
        assert!(Level::Owner.allows(Capability::ManageAdmins));
        for level in [Level::Moderation, Level::Finance, Level::ReadOnly] {
            assert!(!level.allows(Capability::ManageAdmins));
            assert!(!level.allows(Capability::ViewFullAudit));
        }
    }

    #[test]
    fn moderation_and_finance_stay_in_their_own_lanes() {
        assert!(Level::Moderation.allows(Capability::Moderate));
        assert!(Level::Moderation.allows(Capability::ViewEvidence));
        assert!(!Level::Moderation.allows(Capability::ViewFinance));
        assert!(!Level::Moderation.allows(Capability::ManageFinance));

        assert!(Level::Finance.allows(Capability::ViewFinance));
        assert!(Level::Finance.allows(Capability::ManageFinance));
        assert!(!Level::Finance.allows(Capability::Moderate));
        assert!(!Level::Finance.allows(Capability::ViewEvidence));
    }

    #[test]
    fn a_read_only_member_can_look_but_never_touch() {
        assert!(Level::ReadOnly.allows(Capability::ViewOperations));
        for capability in [
            Capability::Moderate,
            Capability::ViewEvidence,
            Capability::ViewFinance,
            Capability::ManageFinance,
            Capability::ManageAdmins,
            Capability::ViewFullAudit,
        ] {
            assert!(!Level::ReadOnly.allows(capability));
        }
    }

    #[test]
    fn every_level_may_read_the_operational_overview() {
        for level in [
            Level::Owner,
            Level::Moderation,
            Level::Finance,
            Level::ReadOnly,
        ] {
            assert!(level.allows(Capability::ViewOperations));
        }
    }
}
