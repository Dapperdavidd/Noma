//! The private owner and administrator console.
//!
//! Served under `/api/v1/console`. Nothing here is reachable without a current
//! row in `admin_members` and a recently confirmed second factor, and nothing
//! here depends on the console's address being secret.

pub mod access;
mod enrolment;
mod members;
mod operations;

use actix_web::web;

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg
        // Session and second factor.
        .route("/console/session", web::get().to(enrolment::session))
        .route(
            "/console/second-factor/setup",
            web::post().to(enrolment::begin_enrolment),
        )
        .route(
            "/console/second-factor/confirm",
            web::post().to(enrolment::confirm_enrolment),
        )
        .route(
            "/console/second-factor",
            web::post().to(enrolment::confirm_second_factor),
        )
        .route("/console/lock", web::post().to(enrolment::lock))
        .route(
            "/console/recovery-code",
            web::post().to(enrolment::replace_recovery_code),
        )
        // Devices.
        .route("/console/devices", web::get().to(enrolment::devices))
        .route(
            "/console/devices",
            web::delete().to(enrolment::revoke_other_devices),
        )
        .route(
            "/console/devices/{handle}",
            web::delete().to(enrolment::revoke_device),
        )
        // Administrators and invitations.
        .route("/console/members", web::get().to(members::list_members))
        .route(
            "/console/members/{id}",
            web::patch().to(members::change_member),
        )
        .route(
            "/console/invitations",
            web::get().to(members::list_invitations),
        )
        .route("/console/invitations", web::post().to(members::invite))
        .route(
            "/console/invitations/accept",
            web::post().to(members::accept),
        )
        .route(
            "/console/invitations/{id}",
            web::delete().to(members::revoke_invitation),
        )
        .route("/console/audit", web::get().to(members::audit))
        // Operations.
        .route("/console/metrics", web::get().to(operations::metrics))
        .route("/console/health", web::get().to(operations::health))
        .route(
            "/console/maintenance/saved-search-alerts",
            web::post().to(operations::run_saved_search_alerts),
        )
        .route("/console/queue/{kind}", web::get().to(operations::queue))
        .route("/console/duplicates", web::get().to(operations::duplicates))
        .route("/console/reviews/{id}", web::post().to(operations::review))
        .route(
            "/console/reports/{id}",
            web::patch().to(operations::review_report),
        )
        .route(
            "/console/users/{id}",
            web::patch().to(operations::user_action),
        )
        .route(
            "/console/properties/{id}/pin",
            web::patch().to(operations::correct_pin),
        )
        .route("/console/finance", web::get().to(operations::finance))
        .route(
            "/console/finance/{id}/events",
            web::get().to(operations::payment_events),
        )
        .route(
            "/console/finance/{id}/refund",
            web::post().to(operations::record_refund),
        );
}
