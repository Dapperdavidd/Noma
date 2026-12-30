use crate::error::{ApiError, bad};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
/// `Serialize` so a saved search can be stored as the same set of filters the
/// public search endpoint accepts, and read back through the same builder.
/// Absent filters are skipped so stored filters contain only what was chosen.
#[derive(Deserialize, Serialize, Default)]
#[serde(default)]
pub struct Search {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listing_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub property_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub city_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_price: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_price: Option<i64>,
    /// Filters on the whole amount needed to move in, not the headline price.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_move_in: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_bedrooms: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_bedrooms: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amenities: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<String>,
    /// Only listings available on or before this date.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available_by: Option<chrono::NaiveDate>,
    /// Map bounds: the visible rectangle, as sent by the map component.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub north: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub south: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub west: Option<f64>,
    /// "Near me": a point and a radius in kilometres.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub near_latitude: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub near_longitude: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius_km: Option<f64>,
    /// Ask only for listings that can be drawn on a map.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mapped: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
    /// Only listings published after this moment.
    ///
    /// Not accepted from a query string: it exists so the saved-search alert
    /// pass can ask "what is new since I last looked?" through the very same
    /// filter builder the public search uses, which is what keeps an alert's
    /// idea of a match identical to the site's.
    #[serde(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_after: Option<chrono::DateTime<chrono::Utc>>,
}

impl Search {
    /// The visible map rectangle, once it is known to be a usable one.
    pub fn bounds(&self) -> Result<Option<(f64, f64, f64, f64)>, ApiError> {
        match (self.north, self.south, self.east, self.west) {
            (None, None, None, None) => Ok(None),
            (Some(north), Some(south), Some(east), Some(west)) => {
                let finite = [north, south, east, west].iter().all(|v| v.is_finite());
                if !finite
                    || !(-90.0..=90.0).contains(&north)
                    || !(-90.0..=90.0).contains(&south)
                    || !(-180.0..=180.0).contains(&east)
                    || !(-180.0..=180.0).contains(&west)
                    || north <= south
                {
                    return Err(bad("Invalid map area"));
                }
                Ok(Some((north, south, east, west)))
            }
            _ => Err(bad("A map area needs all four edges")),
        }
    }

    /// The "near me" centre and radius, defaulted to 5 km and capped at 100 km
    /// so one request cannot ask for the whole country by radius.
    pub fn nearby(&self) -> Result<Option<(f64, f64, f64)>, ApiError> {
        match (self.near_latitude, self.near_longitude) {
            (None, None) => Ok(None),
            (Some(latitude), Some(longitude)) => {
                let radius = self.radius_km.unwrap_or(5.0);
                if !latitude.is_finite()
                    || !longitude.is_finite()
                    || !radius.is_finite()
                    || !(-90.0..=90.0).contains(&latitude)
                    || !(-180.0..=180.0).contains(&longitude)
                    || !(0.1..=100.0).contains(&radius)
                {
                    return Err(bad("Invalid search area"));
                }
                Ok(Some((latitude, longitude, radius)))
            }
            _ => Err(bad("A nearby search needs a latitude and a longitude")),
        }
    }
}
#[derive(Deserialize)]
#[serde(untagged)]
pub enum ListingImage {
    External(String),
    Managed { upload_id: Uuid, url: String },
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum ListingVideo {
    External(String),
    Managed { upload_id: Uuid, url: String },
}

impl ListingVideo {
    pub fn url(&self) -> &str {
        match self {
            Self::External(url) | Self::Managed { url, .. } => url,
        }
    }

    pub fn upload_id(&self) -> Option<Uuid> {
        match self {
            Self::External(_) => None,
            Self::Managed { upload_id, .. } => Some(*upload_id),
        }
    }
}

impl ListingImage {
    pub fn url(&self) -> &str {
        match self {
            Self::External(url) | Self::Managed { url, .. } => url,
        }
    }

    pub fn upload_id(&self) -> Option<Uuid> {
        match self {
            Self::External(_) => None,
            Self::Managed { upload_id, .. } => Some(*upload_id),
        }
    }
}

/// Residential categories. A home that someone lives in never publishes an
/// exact pin, because a precise public location for an occupied residence
/// exposes the people inside it.
pub const RESIDENTIAL_TYPES: [&str; 3] = ["apartment", "house", "duplex"];

/// Papers a seller can say they hold. Anything short of these cannot be
/// advertised for sale, because a buyer would have no title to check.
pub const TITLE_DOCUMENTS: [&str; 6] = [
    "certificate_of_occupancy",
    "governors_consent",
    "right_of_occupancy",
    "registered_deed",
    "excision_or_gazette",
    "unregistered_papers",
];

pub const MAX_AMOUNT: i64 = 9_007_199_254_740_991;

#[derive(Deserialize)]
pub struct Listing {
    pub title: String,
    pub description: String,
    pub listing_type: String,
    #[serde(default = "default_lister_relationship")]
    pub lister_relationship: String,
    pub property_type: String,
    /// Only for a sale: the title papers the lister says they hold.
    pub title_document: Option<String>,
    pub price: i64,
    pub rental_period: Option<String>,
    /// Recurring and one-off amounts a tenant or buyer must also pay. Together
    /// with `price` these make up the move-in total shown on the listing.
    pub service_charge: Option<i64>,
    pub caution_deposit: Option<i64>,
    pub agency_fee: Option<i64>,
    pub legal_fee: Option<i64>,
    pub other_fees: Option<i64>,
    pub fees_note: Option<String>,
    pub available_from: Option<chrono::NaiveDate>,
    pub bedrooms: Option<i16>,
    pub bathrooms: Option<i16>,
    pub size_sqm: Option<i32>,
    pub state_id: Uuid,
    pub city_id: Uuid,
    pub area_id: Option<Uuid>,
    pub address: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    #[serde(default = "default_location_precision")]
    pub location_precision: String,
    pub images: Vec<ListingImage>,
    #[serde(default)]
    pub videos: Vec<ListingVideo>,
    #[serde(default)]
    pub amenity_ids: Vec<Uuid>,
}
impl Listing {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !(5..=200).contains(&self.title.trim().len())
            || !(30..=20000).contains(&self.description.trim().len())
            || self.address.trim().is_empty()
            || self.address.len() > 500
        {
            return Err(bad(
                "Provide a title (5–200 characters), description (30–20,000 characters), and address",
            ));
        }
        if !["sale", "rent", "short_let"].contains(&self.listing_type.as_str())
            || ![
                "apartment",
                "house",
                "duplex",
                "land",
                "commercial",
                "office",
            ]
            .contains(&self.property_type.as_str())
        {
            return Err(bad("Invalid property or listing type"));
        }
        if !["owner", "authorized_agent"].contains(&self.lister_relationship.as_str()) {
            return Err(bad("Invalid relationship to the property"));
        }
        if self.price <= 0
            || self.price > 9_007_199_254_740_991
            || self.bedrooms.is_some_and(|v| v < 0)
            || self.bathrooms.is_some_and(|v| v < 0)
            || self.size_sqm.is_some_and(|v| v <= 0)
        {
            return Err(bad("Invalid price, room count, or size"));
        }
        if (self.listing_type == "sale" && self.rental_period.is_some())
            || (self.listing_type != "sale"
                && !self
                    .rental_period
                    .as_deref()
                    .is_some_and(|v| ["day", "month", "year"].contains(&v)))
        {
            return Err(bad("Choose a rental period for rental listings"));
        }
        if self.title_document.as_deref().is_some_and(|document| {
            self.listing_type != "sale" || !TITLE_DOCUMENTS.contains(&document)
        }) {
            return Err(bad("Choose a valid title document for a property on sale"));
        }
        if self.amenity_ids.len() > 30 {
            return Err(bad("Choose at most 30 amenities"));
        }
        if self
            .fees()
            .iter()
            .any(|amount| amount.is_some_and(|value| !(0..=MAX_AMOUNT).contains(&value)))
        {
            return Err(bad("Fees and deposits cannot be negative"));
        }
        if self
            .fees_note
            .as_deref()
            .map(str::trim)
            .is_some_and(|note| note.len() > 1000)
        {
            return Err(bad("Keep the note about fees under 1,000 characters"));
        }
        if let Some(available) = self.available_from {
            let today = chrono::Utc::now().date_naive();
            if available < today - chrono::Duration::days(365)
                || available > today + chrono::Duration::days(730)
            {
                return Err(bad("Choose an availability date within the next two years"));
            }
        }
        if !crate::maps::valid_precision(&self.location_precision) {
            return Err(bad("Invalid location precision"));
        }
        if self.location_precision == "exact"
            && RESIDENTIAL_TYPES.contains(&self.property_type.as_str())
        {
            return Err(bad(
                "A home that people live in must publish an approximate map pin",
            ));
        }
        if self.latitude.is_some() != self.longitude.is_some() {
            return Err(bad("A map pin needs both a latitude and a longitude"));
        }
        if self.images.is_empty()
            || self.images.len() > 20
            || self
                .images
                .iter()
                .map(ListingImage::url)
                .any(|url| !url.starts_with("https://") || url.len() > 2048)
        {
            return Err(bad("Provide 1–20 HTTPS image URLs"));
        }
        if self.videos.len() > 8
            || self
                .videos
                .iter()
                .map(ListingVideo::url)
                .any(|url| !url.starts_with("https://") || url.len() > 2048)
        {
            return Err(bad("Provide up to 8 HTTPS video or YouTube URLs"));
        }
        let mut upload_ids = self
            .images
            .iter()
            .filter_map(ListingImage::upload_id)
            .collect::<Vec<_>>();
        let managed_count = upload_ids.len();
        upload_ids.sort_unstable();
        upload_ids.dedup();
        if upload_ids.len() != managed_count {
            return Err(bad("A managed photo cannot be used more than once"));
        }
        let mut video_upload_ids = self
            .videos
            .iter()
            .filter_map(ListingVideo::upload_id)
            .collect::<Vec<_>>();
        let video_managed_count = video_upload_ids.len();
        video_upload_ids.sort_unstable();
        video_upload_ids.dedup();
        if video_upload_ids.len() != video_managed_count {
            return Err(bad("A managed video cannot be used more than once"));
        }
        Ok(())
    }
}

impl Listing {
    pub fn fees(&self) -> [Option<i64>; 5] {
        [
            self.service_charge,
            self.caution_deposit,
            self.agency_fee,
            self.legal_fee,
            self.other_fees,
        ]
    }

    /// The validated pin, if the lister placed one.
    pub fn pin(&self) -> Result<Option<crate::maps::Pin>, ApiError> {
        match (self.latitude, self.longitude) {
            (Some(latitude), Some(longitude)) => {
                let pin = crate::maps::Pin::new(latitude, longitude)?;
                // A box around Nigeria. It catches a lister pressing "use my
                // location" abroad, or typing the two numbers the wrong way
                // round, before the listing lands in another country.
                if !(4.0..=14.0).contains(&latitude) || !(2.5..=15.0).contains(&longitude) {
                    return Err(bad(
                        "The map pin is outside Nigeria. Move it to where the property is",
                    ));
                }
                Ok(Some(pin))
            }
            _ => Ok(None),
        }
    }
}

fn default_lister_relationship() -> String {
    "owner".into()
}

fn default_location_precision() -> String {
    "approximate".into()
}
#[derive(Deserialize)]
pub struct Status {
    pub status: String,
}
