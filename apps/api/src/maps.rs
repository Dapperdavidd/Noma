//! Map support.
//!
//! Tiles are drawn in the browser by MapLibre GL JS from an OpenStreetMap-based
//! vector tile host, which needs no account and no key, so nothing secret is
//! shipped to the page and there is no per-view cost to watch.
//!
//! Address search and reverse geocoding are proxied through this API rather than
//! called from the browser, for three reasons: the geocoding key stays on the
//! server, the free daily allowance cannot be burned by anonymous traffic
//! because both endpoints require a signed-in account, and the content security
//! policy needs to allow one fewer third-party origin. Search text is passed
//! straight through and is never written to the logs.
//!
//! This module also owns the privacy rule that decides which coordinates a
//! listing publishes, which is the part that must not drift.

use crate::{
    auth,
    error::{ApiError, bad},
};
use actix_web::{HttpRequest, HttpResponse, http::StatusCode, web};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;

/// Size of the grid an approximate public pin is snapped to, in degrees.
/// About 550 m north to south, and about 520 m east to west at Nigerian
/// latitudes: the right street and neighbourhood, not the right doorstep.
const APPROXIMATE_GRID_DEGREES: f64 = 0.005;

/// Where the browser fetches vector tiles and the style that describes them.
/// Overridable so the tiles can be self-hosted later without a rebuild of the
/// front end.
const DEFAULT_STYLE_URL: &str = "https://tiles.openfreemap.org/styles/bright";

/// Shown on every map. The tile licence requires crediting OpenStreetMap and
/// the tile producer, so this travels with the style rather than being left to
/// whichever component happens to draw a map.
const DEFAULT_ATTRIBUTION: &str = "\u{a9} <a href=\"https://openfreemap.org\" target=\"_blank\" rel=\"noreferrer\">OpenFreeMap</a> \u{a9} <a href=\"https://www.openmaptiles.org/\" target=\"_blank\" rel=\"noreferrer\">OpenMapTiles</a> Data from <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noreferrer\">OpenStreetMap</a>";

/// Most results a geocoding lookup may return, so one typed character cannot
/// pull a long list through the proxy.
const SEARCH_RESULTS: usize = 6;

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

fn env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn style_url() -> Option<String> {
    // An explicit "off" switch, so a deployment can run without any map at all
    // and get the list-only fallback rather than a broken canvas.
    if env("MAP_TILES_DISABLED").is_some_and(|value| value == "true") {
        return None;
    }
    Some(env("MAP_STYLE_URL").unwrap_or_else(|| DEFAULT_STYLE_URL.to_owned()))
}

fn geocoding_key() -> Option<String> {
    env("GEOAPIFY_API_KEY")
}

/// True when a map can be drawn at all. Tiles need no credentials, so this is
/// about whether a deployment has turned maps off, not about a missing key.
pub fn configured() -> bool {
    style_url().is_some()
}

/// What the browser needs to draw a map, and whether address search will work.
///
/// Anonymous visitors see maps, so this is not behind sign-in. It carries no
/// secret: the tile host is public and the geocoding key stays on the server.
pub async fn config() -> Result<HttpResponse, ApiError> {
    let Some(style) = style_url() else {
        return Ok(HttpResponse::Ok().json(json!({
            "configured": false,
            "reason": "Maps are turned off for this deployment.",
        })));
    };
    Ok(HttpResponse::Ok()
        .insert_header(("Cache-Control", "public, max-age=300"))
        .json(json!({
            "configured": true,
            "style_url": style,
            "attribution": env("MAP_ATTRIBUTION").unwrap_or_else(|| DEFAULT_ATTRIBUTION.to_owned()),
            // Drives the copy in the pin picker: without this, searching is
            // hidden and typed coordinates are offered instead.
            "search": geocoding_key().is_some(),
        })))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
}

#[derive(Deserialize)]
pub struct ReverseQuery {
    latitude: f64,
    longitude: f64,
}

#[derive(Deserialize)]
struct GeoapifyResult {
    formatted: Option<String>,
    name: Option<String>,
    address_line1: Option<String>,
    street: Option<String>,
    city: Option<String>,
    state: Option<String>,
    lat: f64,
    lon: f64,
}

#[derive(Deserialize)]
struct GeoapifyResponse {
    #[serde(default)]
    results: Vec<GeoapifyResult>,
}

impl GeoapifyResult {
    fn to_place(&self) -> Value {
        let parts: Vec<&str> = [
            self.address_line1.as_deref(),
            self.street.as_deref(),
            self.city.as_deref(),
            self.state.as_deref(),
        ]
        .into_iter()
        .flatten()
        .collect();
        let address = self
            .formatted
            .clone()
            .unwrap_or_else(|| parts.join(", "))
            .trim()
            .to_owned();
        let name = self
            .name
            .clone()
            .or_else(|| self.address_line1.clone())
            .or_else(|| parts.first().map(|value| (*value).to_owned()))
            .unwrap_or_else(|| "Selected location".to_owned());
        json!({
            "name": name,
            "address": address,
            "coordinate": {"latitude": self.lat, "longitude": self.lon},
        })
    }
}

fn unavailable() -> ApiError {
    ApiError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Address search is temporarily unavailable",
    )
}

async fn geoapify(path: &str, parameters: &[(&str, String)]) -> Result<GeoapifyResponse, ApiError> {
    let Some(key) = geocoding_key() else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Address search is not configured on this server",
        ));
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|_| unavailable())?;
    let mut request = client
        .get(format!("https://api.geoapify.com/v1/geocode/{path}"))
        // Nigeria only: an unbiased search returns the wrong Ikeja.
        .query(&[
            ("filter", "countrycode:ng"),
            ("format", "json"),
            ("lang", "en"),
        ])
        .query(&[("apiKey", key)]);
    for (name, value) in parameters {
        request = request.query(&[(name, value)]);
    }
    let response = request.send().await.map_err(|error| {
        // The query itself is never logged.
        tracing::warn!(%error, path, "A geocoding request failed");
        unavailable()
    })?;
    if !response.status().is_success() {
        tracing::warn!(status = %response.status(), path, "Geocoding returned an error status");
        return Err(unavailable());
    }
    response.json::<GeoapifyResponse>().await.map_err(|error| {
        tracing::warn!(%error, path, "A geocoding response could not be read");
        unavailable()
    })
}

/// Find candidate places for a typed address.
///
/// Signed-in only. Only a lister placing a pin needs this, and requiring an
/// account means anonymous traffic cannot exhaust the free daily allowance.
pub async fn search(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    query: web::Query<SearchQuery>,
) -> Result<HttpResponse, ApiError> {
    auth::current(&req, &pool).await?;
    let text = query.q.trim();
    if text.len() < 3 {
        return Ok(HttpResponse::Ok().json(json!({"data": []})));
    }
    if text.len() > 200 {
        return Err(bad("That address is too long to search for"));
    }
    let found = geoapify(
        "autocomplete",
        &[
            ("text", text.to_owned()),
            ("limit", SEARCH_RESULTS.to_string()),
        ],
    )
    .await?;
    let places: Vec<Value> = found
        .results
        .iter()
        .take(SEARCH_RESULTS)
        .map(GeoapifyResult::to_place)
        .collect();
    Ok(HttpResponse::Ok().json(json!({"data": places})))
}

/// Describe a dropped pin in words, so a lister can confirm they put it on the
/// right street. Signed-in only, for the same reason as `search`.
pub async fn describe(
    req: HttpRequest,
    pool: web::Data<PgPool>,
    query: web::Query<ReverseQuery>,
) -> Result<HttpResponse, ApiError> {
    auth::current(&req, &pool).await?;
    let pin = Pin::new(query.latitude, query.longitude)?;
    let found = geoapify(
        "reverse",
        &[
            ("lat", pin.latitude.to_string()),
            ("lon", pin.longitude.to_string()),
            ("limit", "1".to_owned()),
        ],
    )
    .await?;
    let address = found
        .results
        .first()
        .map(|result| result.to_place()["address"].clone())
        .unwrap_or(Value::Null);
    Ok(HttpResponse::Ok().json(json!({"address": address})))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/maps/config", web::get().to(config))
        .route("/maps/search", web::get().to(search))
        .route("/maps/describe", web::get().to(describe));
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
    fn a_place_is_normalised_from_whatever_fields_the_geocoder_returned() {
        let full = GeoapifyResult {
            formatted: Some("12 Admiralty Way, Lekki Phase 1, Lagos".into()),
            name: Some("Admiralty Way".into()),
            address_line1: None,
            street: None,
            city: Some("Lagos".into()),
            state: None,
            lat: 6.4412,
            lon: 3.4712,
        };
        let place = full.to_place();
        assert_eq!(place["name"], "Admiralty Way");
        assert_eq!(place["address"], "12 Admiralty Way, Lekki Phase 1, Lagos");
        assert_eq!(place["coordinate"]["latitude"], 6.4412);
        assert_eq!(place["coordinate"]["longitude"], 3.4712);

        // A sparse result must still produce something a person can read,
        // rather than an empty row in the picker.
        let sparse = GeoapifyResult {
            formatted: None,
            name: None,
            address_line1: None,
            street: Some("Admiralty Way".into()),
            city: Some("Lagos".into()),
            state: Some("Lagos".into()),
            lat: 6.4412,
            lon: 3.4712,
        };
        let place = sparse.to_place();
        assert_eq!(place["name"], "Admiralty Way");
        assert_eq!(place["address"], "Admiralty Way, Lagos, Lagos");

        let empty = GeoapifyResult {
            formatted: None,
            name: None,
            address_line1: None,
            street: None,
            city: None,
            state: None,
            lat: 6.4412,
            lon: 3.4712,
        };
        assert_eq!(empty.to_place()["name"], "Selected location");
    }
}
