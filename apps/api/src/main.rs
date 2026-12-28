mod agents;
mod auth;
mod billing;
mod bootstrap;
mod community;
mod console;
mod email;
mod error;
mod google_auth;
mod images;
mod inspections;
mod maintenance;
mod maps;
mod meetings;
mod notifications;
mod observability;
mod pagination;
mod properties;
mod property_verification;
mod reports;
mod saved_searches;
mod security;
mod seo;
mod totp;
use actix_files::{Files, NamedFile};
use actix_web::{
    App, HttpServer,
    dev::{Service, ServiceRequest, ServiceResponse, fn_service},
    http::{
        StatusCode,
        header::{CACHE_CONTROL, HeaderName, HeaderValue},
    },
    middleware::{Compress, DefaultHeaders, Logger},
    web,
};
use sqlx::postgres::PgPoolOptions;

fn parse_web_origins(configured: &str) -> Vec<String> {
    let origins: Vec<_> = configured
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .map(str::to_owned)
        .collect();

    if origins.is_empty() {
        vec!["http://localhost:5173".into()]
    } else {
        origins
    }
}

fn web_origins() -> Vec<String> {
    let configured = std::env::var("WEB_ORIGINS")
        .or_else(|_| std::env::var("WEB_ORIGIN"))
        .unwrap_or_else(|_| "http://localhost:5173".into());
    parse_web_origins(&configured)
}

#[cfg(test)]
mod tests {
    use super::parse_web_origins;

    #[test]
    fn parses_and_trims_an_origin_allowlist() {
        assert_eq!(
            parse_web_origins(" http://localhost:5173, http://127.0.0.1:5173 "),
            ["http://localhost:5173", "http://127.0.0.1:5173"]
        );
    }

    #[test]
    fn falls_back_when_the_allowlist_is_empty() {
        assert_eq!(parse_web_origins(" , "), ["http://localhost:5173"]);
    }
}

#[actix_web::main]
async fn main() -> std::io::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let database = std::env::var("DATABASE_URL").expect("DATABASE_URL is required");
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(std::time::Duration::from_secs(5))
        .connect(&database)
        .await
        .expect("Cannot connect to PostgreSQL");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("Database migrations failed");
    // A fresh database has no administrators, so the console would have no way
    // in. This grants owner access once, to a named existing account.
    bootstrap::run(&pool).await;
    auth::spawn_session_cleanup(pool.clone());
    maintenance::spawn(pool.clone(), email::EmailClient::from_env());
    let origins = web_origins();
    let bind = std::env::var("API_BIND")
        .or_else(|_| std::env::var("PORT").map(|port| format!("0.0.0.0:{port}")))
        .unwrap_or_else(|_| "127.0.0.1:8080".into());
    let static_dir = std::env::var("STATIC_DIR").ok();
    tracing::info!(%bind,"NOMA API starting");
    // HTTPS-only headers follow the same switch as the secure session cookie.
    let transport_security = std::env::var("COOKIE_SECURE").as_deref() != Ok("false");
    let client_address = web::Data::new(security::ClientAddress::from_env());
    let limiter = web::Data::new(security::RateLimiter::from_env());
    let email = web::Data::new(email::EmailClient::from_env());
    let billing = web::Data::new(billing::BillingClient::from_env());
    let google = web::Data::new(google_auth::GoogleVerifier::from_env());
    HttpServer::new(move || {
        let cors_origins = origins.clone();
        let allowed_origins = origins.clone();
        let limits = limiter.clone();
        let addresses = client_address.clone();
        let static_files = static_dir.clone();
        App::new()
            .app_data(web::Data::new(pool.clone()))
            .app_data(email.clone())
            .app_data(billing.clone())
            .app_data(google.clone())
            .app_data(client_address.clone())
            .app_data(
                web::JsonConfig::default()
                    .limit(64 * 1024)
                    .error_handler(|_, _| {
                        crate::error::bad("Invalid JSON request or request too large").into()
                    }),
            )
            .app_data(
                web::PathConfig::default()
                    .error_handler(|_, _| crate::error::bad("Invalid property identifier").into()),
            )
            .wrap(Compress::default())
            .wrap(Logger::default())
            .wrap_fn(|req, srv| {
                let request_id = uuid::Uuid::new_v4().to_string();
                let method = req.method().clone();
                let path = req.path().to_owned();
                let started = std::time::Instant::now();
                let future = srv.call(req);
                async move {
                    let mut response = future.await?;
                    response.headers_mut().insert(
                        HeaderName::from_static("x-request-id"),
                        HeaderValue::from_str(&request_id).expect("UUID is a valid header value"),
                    );
                    tracing::info!(
                        request_id,
                        method = %method,
                        path,
                        status = response.status().as_u16(),
                        elapsed_ms = started.elapsed().as_millis(),
                        "Request completed"
                    );
                    Ok(response)
                }
            })
            .wrap(
                security::security_headers(transport_security)
                    .into_iter()
                    .fold(DefaultHeaders::new(), |headers, (name, value)| {
                        headers.add((name, value))
                    }),
            )
            .wrap(
                actix_cors::Cors::default()
                    .allowed_origin_fn(move |value, _| {
                        value
                            .to_str()
                            .is_ok_and(|origin| cors_origins.iter().any(|item| item == origin))
                    })
                    .allowed_methods(vec!["GET", "POST", "PUT", "PATCH", "DELETE"])
                    .allowed_headers(vec!["Content-Type"])
                    .supports_credentials(),
            )
            .wrap_fn(move |req, srv| {
                let safe = matches!(
                    *req.method(),
                    actix_web::http::Method::GET
                        | actix_web::http::Method::HEAD
                        | actix_web::http::Method::OPTIONS
                );
                let provider_callback = req.path() == "/api/v1/billing/webhooks/paystack";
                let valid = safe
                    || provider_callback
                    || req
                        .headers()
                        .get("origin")
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|origin| allowed_origins.iter().any(|item| item == origin));
                let peer = req.peer_addr().map(|peer| peer.ip());
                let throttled = !safe
                    && addresses.resolve(req.headers(), peer).is_some_and(|ip| {
                        !limits.allow(
                            ip,
                            req.path().starts_with("/api/v1/auth/")
                                || req.path().starts_with("/api/v1/console/second-factor"),
                        )
                    });
                let future = if valid && !throttled {
                    Some(srv.call(req))
                } else {
                    None
                };
                async move {
                    match future {
                        Some(f) => f.await,
                        None if throttled => Err(crate::error::ApiError(
                            actix_web::http::StatusCode::TOO_MANY_REQUESTS,
                            "Too many requests. Please try again later.",
                        )
                        .into()),
                        None => Err(crate::error::ApiError(
                            actix_web::http::StatusCode::FORBIDDEN,
                            "Invalid request origin",
                        )
                        .into()),
                    }
                }
            })
            // Uptime monitors commonly probe with HEAD, so both verbs answer.
            .route("/health", web::get().to(observability::live))
            .route("/health", web::head().to(observability::live))
            .route("/ready", web::get().to(observability::ready))
            .route("/ready", web::head().to(observability::ready))
            .configure(seo::routes)
            .service(
                web::scope("/api/v1")
                    .configure(auth::routes)
                    .configure(billing::routes)
                    .configure(properties::routes)
                    .configure(property_verification::routes)
                    .configure(reports::routes)
                    .configure(saved_searches::routes)
                    .configure(community::routes)
                    .configure(images::routes)
                    .configure(inspections::routes)
                    .configure(meetings::routes)
                    .configure(notifications::routes)
                    .configure(agents::routes)
                    .configure(maps::routes)
                    .configure(console::routes),
            )
            .configure(move |cfg| {
                if let Some(directory) = static_files.clone() {
                    let index = std::path::PathBuf::from(&directory).join("index.html");
                    // Built file names contain a hash of their contents, so a
                    // browser may keep them for good. Without this every visit
                    // downloads the whole application again. A file that is not
                    // there is a 404, not the page shell, and is never cached.
                    cfg.service(
                        web::scope("/assets")
                            .wrap_fn(|req, srv| {
                                let future = srv.call(req);
                                async move {
                                    let mut response = future.await?;
                                    if response.status().is_success()
                                        || response.status() == StatusCode::NOT_MODIFIED
                                    {
                                        response.headers_mut().insert(
                                            CACHE_CONTROL,
                                            HeaderValue::from_static(
                                                "public, max-age=31536000, immutable",
                                            ),
                                        );
                                    }
                                    Ok(response)
                                }
                            })
                            .service(Files::new("", index.with_file_name("assets"))),
                    );
                    cfg.service(
                        Files::new("/", directory)
                            .index_file("index.html")
                            .prefer_utf8(true)
                            // Every unmatched path is the single-page shell.
                            // Before sending it, the preview tags are rewritten
                            // for a listing, and the signed-in areas and the
                            // console are marked as not for indexing.
                            .default_handler(fn_service(move |request: ServiceRequest| {
                                let index = index.clone();
                                async move {
                                    let pool =
                                        request.app_data::<web::Data<sqlx::PgPool>>().cloned();
                                    let path = request.path().to_owned();
                                    let html = seo::wants_html(request.request());
                                    let (request, _) = request.into_parts();
                                    let shell = match std::fs::read_to_string(&index) {
                                        Ok(shell) => shell,
                                        Err(_) => {
                                            let file = NamedFile::open(&index)?;
                                            let response = file.into_response(&request);
                                            return Ok(ServiceResponse::new(request, response));
                                        }
                                    };
                                    let mut status = StatusCode::OK;
                                    let body = if !html {
                                        shell
                                    } else if seo::private_area(&path) {
                                        seo::mark_private(&shell)
                                    } else if let (Some(slug), Some(pool)) =
                                        (seo::listing_slug(&path), pool)
                                    {
                                        match seo::listing_preview(&pool, slug).await {
                                            Some(preview) => seo::apply_preview(&shell, &preview),
                                            // Still the page, so a lister can open
                                            // their own draft, but a search engine
                                            // is told the listing is gone.
                                            None => {
                                                status = StatusCode::NOT_FOUND;
                                                shell
                                            }
                                        }
                                    } else {
                                        shell
                                    };
                                    let response = actix_web::HttpResponse::build(status)
                                        .content_type("text/html; charset=utf-8")
                                        .insert_header((CACHE_CONTROL, "no-cache"))
                                        .body(body);
                                    Ok(ServiceResponse::new(request, response))
                                }
                            })),
                    );
                }
            })
    })
    .bind(bind)?
    .run()
    .await
}
