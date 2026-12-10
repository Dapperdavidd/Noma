pub(crate) mod dto;
mod handlers;
pub(crate) mod repository;
use actix_web::web;
use handlers::*;
pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/properties", web::get().to(list))
        .route("/properties", web::post().to(create))
        .route("/properties/{id}", web::put().to(update))
        .route("/properties/{id}/status", web::patch().to(status))
        .route("/properties/{id}", web::get().to(detail))
        .route(
            "/properties/{id}/availability",
            web::post().to(confirm_availability),
        )
        .route("/properties/{id}/closure", web::post().to(close))
        .route("/properties/{id}/history", web::get().to(history))
        .route("/dashboard/properties", web::get().to(mine));
}
