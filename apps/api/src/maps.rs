//! Apple Maps support.
//!
//! The browser draws maps with MapKit JS and resolves addresses with its own
//! geocoder, so NOMA never sends a visitor's search to a third-party server
//! itself. What the API provides is the short-lived signed token MapKit JS needs
//! to start, and the privacy rule that decides which coordinates a listing
//! publishes.

use crate::error::{ApiError, bad};
use actix_web::{HttpResponse, http::StatusCode, web};
use serde::Serialize;
use serde_json::json;

/// Size of the grid an approximate public pin is snapped to, in degrees.
/// About 550 m north to south, and about 520 m east to west at Nigerian
/// latitudes: the right street and neighbourhood, not the right doorstep.
const APPROXIMATE_GRID_DEGREES: f64 = 0.005;

/// How long a MapKit JS token stays valid. Apple allows far longer; a short
/// window limits what a copied token is worth.
const TOKEN_MINUTES: i64 = 30;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pin {
    pub latitude: f64,
    pub longitude: f64,
}

impl Pin {
    pub fn new(latitude: f64, longitude: f64) -> Result<Self, ApiError> {
        if !latitude.is_finite()
            || !longitude.is_finite()
            || !(-90.0..=90.0).contains(&latitude)
            || !(-180.0..=180.0).contains(&longitude)
            || (latitude == 0.0 && longitude == 0.0)
        {
            return Err(bad("Place the map pin on the property"));
        }
        // The stored columns are numeric(9,6); round here so what is validated
        // is what is written.
        Ok(Self {
            latitude: (latitude * 1e6).round() / 1e6,
            longitude: (longitude * 1e6).round() / 1e6,
        })
    }

    /// The coordinates this listing may publish.
    ///
    /// `exact` publishes the pin as placed, for a site, a shop, an office or
    /// land where nobody is living. `approximate` snaps to a coarse grid, so a
    /// published listing cannot be used to find the front door of an occupied
    /// home.
    pub fn published(&self, precision: &str) -> (f64, f64) {
        if precision == "exact" {
            return (self.latitude, self.longitude);
        }
        let snap = |value: f64| {
            let snapped = (value / APPROXIMATE_GRID_DEGREES).round() * APPROXIMATE_GRID_DEGREES;
            (snapped * 1e6).round() / 1e6
        };
        (snap(self.latitude), snap(self.longitude))
    }
}

pub fn valid_precision(value: &str) -> bool {
    matches!(value, "exact" | "approximate")
}

struct MapKitKey {
    key_id: String,
    team_id: String,
    private_key: String,
    origin: Option<String>,
}

fn key_from_env() -> Option<MapKitKey> {
    let read = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    Some(MapKitKey {
        key_id: read("APPLE_MAPKIT_KEY_ID")?,
        team_id: read("APPLE_MAPKIT_TEAM_ID")?,
        // Hosting dashboards usually store a multi-line key as a single line
        // with escaped newlines, so both forms are accepted.
        private_key: read("APPLE_MAPKIT_PRIVATE_KEY")?.replace("\\n", "\n"),
        origin: read("APPLE_MAPKIT_ORIGIN").or_else(|| {
            read("PUBLIC_APP_URL").and_then(|url| {
                url.parse::<http_origin::Origin>()
                    .ok()
                    .map(|origin| origin.0)
            })
        }),
    })
}

/// Minimal origin extraction, kept local so no extra dependency is needed.
mod http_origin {
    pub struct Origin(pub String);

    impl std::str::FromStr for Origin {
        type Err = ();

        fn from_str(value: &str) -> Result<Self, Self::Err> {
            let (scheme, rest) = value.split_once("://").ok_or(())?;
            let host = rest.split('/').next().ok_or(())?;
            if host.is_empty() {
                return Err(());
            }
            Ok(Origin(format!("{scheme}://{host}")))
        }
    }
}

pub fn configured() -> bool {
    key_from_env().is_some()
}

#[derive(Serialize)]
struct Claims<'a> {
    iss: &'a str,
    iat: i64,
    exp: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<&'a str>,
}

/// Issue a MapKit JS token.
///
/// Anonymous visitors need maps, so this is not behind sign-in. The `origin`
/// claim ties the token to NOMA's own site and it expires within the hour, so a
/// copied token is of little use elsewhere.
pub async fn token() -> Result<HttpResponse, ApiError> {
    let Some(key) = key_from_env() else {
        return Ok(HttpResponse::Ok().json(json!({
            "configured": false,
            "reason": "Apple MapKit credentials are not set on this server.",
        })));
    };
    let issued = chrono::Utc::now().timestamp();
    let expires = issued + TOKEN_MINUTES * 60;
    let mut header = jsonwebtoken::Header::new(jsonwebtoken::Algorithm::ES256);
    header.kid = Some(key.key_id.clone());
    let encoding =
        jsonwebtoken::EncodingKey::from_ec_pem(key.private_key.as_bytes()).map_err(|error| {
            tracing::error!(%error, "Apple MapKit private key could not be read");
            ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "Maps are temporarily unavailable",
            )
        })?;
    let token = jsonwebtoken::encode(
        &header,
        &Claims {
            iss: &key.team_id,
            iat: issued,
            exp: expires,
            origin: key.origin.as_deref(),
        },
        &encoding,
    )
    .map_err(|error| {
        tracing::error!(%error, "Apple MapKit token could not be signed");
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Maps are temporarily unavailable",
        )
    })?;
    Ok(HttpResponse::Ok()
        // Tokens are per-visitor-session rather than per-page, but they must
        // not be cached by a shared proxy beyond their own lifetime.
        .insert_header((
            "Cache-Control",
            format!("private, max-age={}", TOKEN_MINUTES * 60 / 2),
        ))
        .json(json!({
            "configured": true,
            "token": token,
            "expires_in": TOKEN_MINUTES * 60,
        })))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/maps/token", web::get().to(token));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_coordinates_that_cannot_be_a_place() {
        assert!(Pin::new(91.0, 3.0).is_err());
        assert!(Pin::new(6.4, 181.0).is_err());
        assert!(Pin::new(f64::NAN, 3.0).is_err());
        assert!(Pin::new(f64::INFINITY, 3.0).is_err());
        // A pin left at the default zero/zero is a form that was not filled in.
        assert!(Pin::new(0.0, 0.0).is_err());
        assert!(Pin::new(6.4281, 3.4219).is_ok());
    }

    #[test]
    fn stores_coordinates_at_the_precision_of_the_column() {
        let pin = Pin::new(6.428_123_456, 3.421_987_654).unwrap();
        assert_eq!(pin.latitude, 6.428_123);
        assert_eq!(pin.longitude, 3.421_988);
    }

    #[test]
    fn an_exact_listing_publishes_the_pin_as_placed() {
        let pin = Pin::new(6.428_123, 3.421_988).unwrap();
        assert_eq!(pin.published("exact"), (6.428_123, 3.421_988));
    }

    #[test]
    fn an_approximate_listing_never_publishes_the_doorstep() {
        let pin = Pin::new(6.428_123, 3.421_988).unwrap();
        let (latitude, longitude) = pin.published("approximate");
        assert_ne!(latitude, pin.latitude);
        assert_ne!(longitude, pin.longitude);
        // Snapped to the 0.005 grid, so within roughly 300 m of the real pin
        // but no closer than the grid allows.
        assert!((latitude / APPROXIMATE_GRID_DEGREES).fract().abs() < 1e-9);
        assert!((pin.latitude - latitude).abs() <= APPROXIMATE_GRID_DEGREES / 2.0 + 1e-9);
        assert!((pin.longitude - longitude).abs() <= APPROXIMATE_GRID_DEGREES / 2.0 + 1e-9);
    }

    #[test]
    fn nearby_approximate_pins_collapse_onto_the_same_published_point() {
        // Two homes on the same street must not be distinguishable on a public
        // map, which is the whole purpose of the approximate pin.
        let first = Pin::new(6.4281, 3.4219).unwrap().published("approximate");
        let second = Pin::new(6.4283, 3.4221).unwrap().published("approximate");
        assert_eq!(first, second);
    }

    #[test]
    fn unknown_precision_values_are_treated_as_approximate() {
        let pin = Pin::new(6.428_123, 3.421_988).unwrap();
        assert_eq!(
            pin.published("something-else"),
            pin.published("approximate")
        );
        assert!(valid_precision("exact"));
        assert!(valid_precision("approximate"));
        assert!(!valid_precision("precise"));
    }

    #[test]
    fn an_origin_is_derived_from_the_public_application_url() {
        use std::str::FromStr;
        assert_eq!(
            http_origin::Origin::from_str("https://noma.example/properties?page=2")
                .unwrap()
                .0,
            "https://noma.example"
        );
        assert!(http_origin::Origin::from_str("not-a-url").is_err());
        assert!(http_origin::Origin::from_str("https://").is_err());
    }
}
