use super::dto::{Listing, ListingImage, ListingVideo, Search, Status};
use crate::{
    auth,
    error::{ApiError, bad},
    pagination::{Page, cursor},
};
use actix_web::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;
/// The public shape of a listing in a list or on a map.
///
/// `latitude` and `longitude` here are the *published* coordinates. The precise
/// pin a lister placed is never part of this projection.
/// The projection and the source of a listing card, kept apart.
///
/// They are separate because the projection contains subqueries that each
/// have their own `FROM`. Splitting one combined string on `" FROM "` to add a
/// column would land inside a subquery, so the pieces are named instead.
macro_rules! card_projection {
    () => {
        "jsonb_build_object(\
'id',p.id,'title',p.title,'slug',p.slug,'price',p.price,\
'move_in_total',p.move_in_total,'service_charge',p.service_charge,\
'caution_deposit',p.caution_deposit,'agency_fee',p.agency_fee,\
'legal_fee',p.legal_fee,'other_fees',p.other_fees,\
'listing_type',p.listing_type,'property_type',p.property_type,\
'rental_period',p.rental_period,'bedrooms',p.bedrooms,'bathrooms',p.bathrooms,\
'size_sqm',p.size_sqm,'status',p.status,'is_verified',p.is_verified,\
'verification_status',COALESCE((SELECT v.status FROM property_verification_applications v WHERE v.property_id=p.id ORDER BY v.submitted_at DESC LIMIT 1),CASE WHEN p.is_verified THEN 'approved' ELSE 'unsubmitted' END),\
'is_featured',COALESCE(p.featured_until>now(),false),\
'has_video',EXISTS(SELECT 1 FROM property_videos WHERE property_id=p.id),\
'latitude',p.public_latitude,'longitude',p.public_longitude,\
'location_precision',p.location_precision,\
'available_from',p.available_from,\
'availability_confirmed_at',p.availability_confirmed_at,\
'created_at',p.created_at,'published_at',p.published_at,\
'city',c.name,'state',s.name,'area',a.name,\
'cover_image',(SELECT url FROM property_images WHERE property_id=p.id ORDER BY is_cover DESC,position LIMIT 1)\
)"
    };
}

macro_rules! card_source {
    () => {
        " FROM properties p JOIN cities c ON c.id=p.city_id JOIN states s ON s.id=p.state_id LEFT JOIN areas a ON a.id=p.area_id"
    };
}

/// The public shape of a listing in a list or on a map.
///
/// `latitude` and `longitude` here are the *published* coordinates. The precise
/// pin a lister placed is never part of this projection.
pub(crate) const CARD: &str = concat!("SELECT ", card_projection!(), card_source!());

/// Great-circle distance in kilometres between a fixed point and each row's
/// published pin. Clamped before `acos` because floating point rounding can
/// push the cosine just outside its valid range for very small distances.
const DISTANCE_KM: &str = "(6371*acos(least(1,greatest(-1, \
sin(radians($LAT))*sin(radians(p.public_latitude)) \
+ cos(radians($LAT))*cos(radians(p.public_latitude))*cos(radians(p.public_longitude)-radians($LNG))))))";
/// Build the distance expression with the centre point formatted into it.
///
/// Both numbers are already validated as finite coordinates inside their legal
/// ranges by [`Search::nearby`], and are rendered here with Rust's own float
/// formatting, so no request text reaches the statement.
///
/// The result is rounded to three decimals — one metre — and that same rounded
/// expression is used for the returned value, the radius filter, the cursor and
/// the ordering. Using one expression everywhere is what makes paging through a
/// distance-sorted result correct: the cursor compares against exactly the
/// number the previous page returned.
fn distance_expression(latitude: f64, longitude: f64) -> String {
    format!(
        "round(({})::numeric,3)",
        DISTANCE_KM
            .replace("$LAT", &format!("{latitude:.6}"))
            .replace("$LNG", &format!("{longitude:.6}"))
    )
}

/// `CARD`, with the measured distance from a point added to each result.
fn card_with_distance(latitude: f64, longitude: f64) -> String {
    format!(
        concat!(
            "SELECT ",
            card_projection!(),
            " || jsonb_build_object('distance_km',{})",
            card_source!()
        ),
        distance_expression(latitude, longitude)
    )
}

pub async fn search(pool: &PgPool, query: &Search) -> Result<Value, ApiError> {
    let limit = query.limit.unwrap_or(20).clamp(1, 50);
    let nearby = query.nearby()?;
    let bounds = query.bounds()?;
    let sort = query.sort.as_deref().unwrap_or(if nearby.is_some() {
        "distance"
    } else {
        "newest"
    });
    if !["newest", "price_asc", "price_desc", "featured", "distance"].contains(&sort) {
        return Err(bad("Invalid sort order"));
    }
    if sort == "distance" && nearby.is_none() {
        return Err(bad("Sorting by distance needs a place to measure from"));
    }
    if query
        .listing_type
        .as_deref()
        .is_some_and(|value| !["sale", "rent", "short_let"].contains(&value))
        || query.property_type.as_deref().is_some_and(|value| {
            ![
                "apartment",
                "house",
                "duplex",
                "land",
                "commercial",
                "office",
            ]
            .contains(&value)
        })
    {
        return Err(bad("Invalid property or listing type"));
    }
    if query
        .media
        .as_deref()
        .is_some_and(|value| !["photos", "videos"].contains(&value))
    {
        return Err(bad("Invalid media filter"));
    }
    if query.min_price.is_some_and(|v| v < 0)
        || query.max_price.is_some_and(|v| v < 0)
        || query.max_move_in.is_some_and(|v| v < 0)
        || matches!((query.min_price,query.max_price),(Some(a),Some(b)) if a>b)
    {
        return Err(bad("Invalid price range"));
    }
    if query.min_bedrooms.is_some_and(|value| value < 0)
        || query.max_bedrooms.is_some_and(|value| value < 0)
        || matches!((query.min_bedrooms,query.max_bedrooms),(Some(a),Some(b)) if a>b)
    {
        return Err(bad("Invalid bedroom range"));
    }
    let mut qb: QueryBuilder<Postgres> = match nearby {
        Some((latitude, longitude, _)) => {
            QueryBuilder::new(card_with_distance(latitude, longitude))
        }
        None => QueryBuilder::new(CARD.to_owned()),
    };
    qb.push(" WHERE p.status='active'");
    if let Some(v) = &query.q {
        if v.len() > 200 {
            return Err(bad("Search is too long"));
        }
        // Matched against the place and the type as well as the words, so that
        // "duplex in Lekki" finds a duplex in Lekki whose title says neither.
        qb.push(" AND (to_tsvector('english',p.title || ' ' || p.description || ' ' || p.property_type || ' ' || c.name || ' ' || s.name || ' ' || COALESCE(a.name,'')) @@ plainto_tsquery('english',").push_bind(v).push(") OR c.name ILIKE ").push_bind(format!("%{}%",v.replace('%',"\\%").replace('_',"\\_"))).push(" OR a.name ILIKE ").push_bind(format!("%{}%",v.replace('%',"\\%").replace('_',"\\_"))).push(")");
    }
    if let Some(v) = &query.listing_type {
        qb.push(" AND p.listing_type=").push_bind(v);
    }
    if let Some(v) = &query.property_type {
        qb.push(" AND p.property_type=").push_bind(v);
    }
    if let Some(v) = query.state_id {
        qb.push(" AND p.state_id=").push_bind(v);
    }
    if let Some(v) = query.city_id {
        qb.push(" AND p.city_id=").push_bind(v);
    }
    if let Some(v) = query.area_id {
        qb.push(" AND p.area_id=").push_bind(v);
    }
    if let Some(v) = query.min_price {
        qb.push(" AND p.price>=").push_bind(v);
    }
    if let Some(v) = query.max_price {
        qb.push(" AND p.price<=").push_bind(v);
    }
    if let Some(v) = query.max_move_in {
        qb.push(" AND p.move_in_total<=").push_bind(v);
    }
    if let Some(v) = query.available_by {
        qb.push(" AND (p.available_from IS NULL OR p.available_from<=")
            .push_bind(v)
            .push(")");
    }
    if let Some(v) = query.published_after {
        qb.push(" AND p.published_at>").push_bind(v);
    }
    if query.mapped == Some(true) || bounds.is_some() || nearby.is_some() {
        qb.push(" AND p.public_latitude IS NOT NULL");
    }
    if let Some((north, south, east, west)) = bounds {
        qb.push(" AND p.public_latitude BETWEEN ")
            .push_bind(south)
            .push(" AND ")
            .push_bind(north);
        if west <= east {
            qb.push(" AND p.public_longitude BETWEEN ")
                .push_bind(west)
                .push(" AND ")
                .push_bind(east);
        } else {
            // The visible area crosses the antimeridian, so longitude wraps.
            qb.push(" AND (p.public_longitude>=")
                .push_bind(west)
                .push(" OR p.public_longitude<=")
                .push_bind(east)
                .push(")");
        }
    }
    if let Some((latitude, longitude, radius)) = nearby {
        // A cheap bounding box first so the index does the coarse work, then
        // the great-circle distance for the exact edge of the circle.
        let latitude_span = radius / 110.574;
        let longitude_span = radius / (111.320 * latitude.to_radians().cos().abs().max(0.01));
        qb.push(" AND p.public_latitude BETWEEN ")
            .push_bind(latitude - latitude_span)
            .push(" AND ")
            .push_bind(latitude + latitude_span)
            .push(" AND p.public_longitude BETWEEN ")
            .push_bind(longitude - longitude_span)
            .push(" AND ")
            .push_bind(longitude + longitude_span)
            .push(" AND ")
            .push(distance_expression(latitude, longitude))
            .push("<=")
            .push_bind(radius);
    }
    if let Some(v) = query.min_bedrooms {
        qb.push(" AND p.bedrooms>=").push_bind(v);
    }
    if let Some(v) = query.max_bedrooms {
        qb.push(" AND p.bedrooms<=").push_bind(v);
    }
    if let Some(v) = &query.amenities {
        let ids: Vec<Uuid> = v
            .split(',')
            .filter(|v| !v.is_empty())
            .map(Uuid::parse_str)
            .collect::<Result<_, _>>()
            .map_err(|_| bad("Invalid amenity filter"))?;
        if ids.len() > 30 {
            return Err(bad("Too many amenity filters"));
        }
        for id in ids {
            qb.push(" AND EXISTS(SELECT 1 FROM property_amenities pa WHERE pa.property_id=p.id AND pa.amenity_id=").push_bind(id).push(")");
        }
    }
    match query.media.as_deref() {
        Some("photos") => {
            qb.push(" AND EXISTS(SELECT 1 FROM property_images pi WHERE pi.property_id=p.id)")
        }
        Some("videos") => {
            qb.push(" AND EXISTS(SELECT 1 FROM property_videos pv WHERE pv.property_id=p.id)")
        }
        _ => &mut qb,
    };
    if let Some(cursor) = &query.cursor {
        let (value, id) = cursor
            .rsplit_once('|')
            .ok_or_else(|| bad("Invalid cursor"))?;
        let id = Uuid::parse_str(id).map_err(|_| bad("Invalid cursor"))?;
        if sort == "featured" {
            let values = value.split('~').collect::<Vec<_>>();
            if values.len() != 3 {
                return Err(bad("Invalid cursor"));
            }
            let featured = values[0]
                .parse::<bool>()
                .map_err(|_| bad("Invalid cursor"))?;
            let verified = values[1]
                .parse::<bool>()
                .map_err(|_| bad("Invalid cursor"))?;
            let date = chrono::DateTime::parse_from_rfc3339(values[2])
                .map_err(|_| bad("Invalid cursor"))?
                .with_timezone(&chrono::Utc);
            qb.push(
                " AND (COALESCE(p.featured_until>now(),false),p.is_verified,p.created_at,p.id)<(",
            )
            .push_bind(featured)
            .push(",")
            .push_bind(verified)
            .push(",")
            .push_bind(date)
            .push(",")
            .push_bind(id)
            .push(")");
        } else if sort == "distance" {
            let (latitude, longitude, _) = nearby.ok_or_else(|| bad("Invalid cursor"))?;
            let distance = value.parse::<f64>().map_err(|_| bad("Invalid cursor"))?;
            if !distance.is_finite() || !(0.0..=40_000.0).contains(&distance) {
                return Err(bad("Invalid cursor"));
            }
            qb.push(" AND (")
                .push(distance_expression(latitude, longitude))
                .push(",p.id)>(")
                .push_bind(distance)
                .push("::numeric,")
                .push_bind(id)
                .push(")");
        } else if sort == "newest" {
            let date = chrono::DateTime::parse_from_rfc3339(value)
                .map_err(|_| bad("Invalid cursor"))?
                .with_timezone(&chrono::Utc);
            qb.push(" AND (p.created_at,p.id)<(")
                .push_bind(date)
                .push(",")
                .push_bind(id)
                .push(")");
        } else {
            let price = value.parse::<i64>().map_err(|_| bad("Invalid cursor"))?;
            qb.push(if sort == "price_asc" {
                " AND (p.price,p.id)>("
            } else {
                " AND (p.price,p.id)<("
            })
            .push_bind(price)
            .push(",")
            .push_bind(id)
            .push(")");
        }
    }
    match sort {
        "price_asc" => qb.push(" ORDER BY p.price ASC,p.id ASC"),
        "price_desc" => qb.push(" ORDER BY p.price DESC,p.id DESC"),
        "featured" => qb.push(
            " ORDER BY COALESCE(p.featured_until>now(),false) DESC,p.is_verified DESC,p.created_at DESC,p.id DESC",
        ),
        "distance" => {
            let (latitude, longitude, _) = nearby.expect("a distance sort has a centre");
            qb.push(" ORDER BY ")
                .push(distance_expression(latitude, longitude))
                .push(" ASC,p.id ASC")
        }
        _ => qb.push(" ORDER BY p.created_at DESC,p.id DESC"),
    }
    .push(" LIMIT ")
    .push_bind(limit + 1);
    let mut data: Vec<Value> = qb.build_query_scalar().fetch_all(pool).await?;
    let more = data.len() > limit as usize;
    data.truncate(limit as usize);
    let cursor = if more {
        data.last().map(|v| {
            format!(
                "{}|{}",
                if sort == "featured" {
                    format!(
                        "{}~{}~{}",
                        v["is_featured"].as_bool().unwrap_or(false),
                        v["is_verified"].as_bool().unwrap_or(false),
                        v["created_at"].as_str().unwrap_or_default()
                    )
                } else if sort == "newest" {
                    v["created_at"].as_str().unwrap_or_default().to_string()
                } else if sort == "distance" {
                    // Postgres returns numeric as a JSON string.
                    v["distance_km"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v["distance_km"].to_string())
                } else {
                    v["price"].to_string()
                },
                v["id"].as_str().unwrap_or_default()
            )
        })
    } else {
        None
    };
    Ok(json!({"data":data,"next_cursor":cursor}))
}
pub async fn detail(
    pool: &PgPool,
    slug: String,
    owner: Option<&auth::User>,
) -> Result<Value, ApiError> {
    // `to_jsonb(p)` would otherwise include the precise pin, so the two exact
    // coordinate columns are removed for everyone except the lister and an
    // administrator, and the published pin is supplied under the names the
    // public interface reads. The street address goes with them: publishing it
    // beside an approximate pin would undo the approximation.
    // Upkeep fields, upload identifiers and the lister's phone number, which the
    // listing page never shows, are left out for the same reason.
    let row:Value=sqlx::query_scalar("SELECT (CASE WHEN p.agent_id=$2 OR $3 THEN to_jsonb(p) WHEN p.location_precision='exact' THEN (to_jsonb(p)-'latitude'-'longitude'-'closed_reason'-'stale_reminder_sent_at'-'coordinates_source'-'coordinates_updated_at') ELSE (to_jsonb(p)-'latitude'-'longitude'-'closed_reason'-'stale_reminder_sent_at'-'coordinates_source'-'coordinates_updated_at'-'address') END) || jsonb_build_object('exact_latitude',CASE WHEN p.agent_id=$2 OR $3 THEN to_jsonb(p.latitude) ELSE 'null'::jsonb END,'exact_longitude',CASE WHEN p.agent_id=$2 OR $3 THEN to_jsonb(p.longitude) ELSE 'null'::jsonb END,'latitude',p.public_latitude,'longitude',p.public_longitude,'city',c.name,'state',s.name,'area',a.name,'images',COALESCE((SELECT jsonb_agg(CASE WHEN p.agent_id=$2 OR $3 THEN to_jsonb(i) ELSE to_jsonb(i)-'public_id'-'upload_id' END ORDER BY i.position) FROM property_images i WHERE i.property_id=p.id),'[]'::jsonb),'videos',COALESCE((SELECT jsonb_agg(CASE WHEN p.agent_id=$2 OR $3 THEN to_jsonb(v) ELSE to_jsonb(v)-'public_id'-'upload_id' END ORDER BY v.position) FROM property_videos v WHERE v.property_id=p.id),'[]'::jsonb),'amenity_ids',COALESCE((SELECT jsonb_agg(pa.amenity_id) FROM property_amenities pa WHERE pa.property_id=p.id),'[]'::jsonb),'amenities',COALESCE((SELECT jsonb_agg(am.name) FROM amenities am JOIN property_amenities pa ON pa.amenity_id=am.id WHERE pa.property_id=p.id),'[]'::jsonb),'agent',jsonb_build_object('id',u.id,'first_name',u.first_name,'last_name',u.last_name,'phone',CASE WHEN p.agent_id=$2 OR $3 THEN u.phone END,'whatsapp',u.whatsapp,'telegram',u.telegram,'instagram',u.instagram,'agency_name',ap.agency_name,'role',u.role,'verification_status',COALESCE(ap.verification_status,'unsubmitted'),'rating',COALESCE((SELECT round(avg(r.rating)::numeric,1) FROM agent_reviews r WHERE r.agent_id=u.id),0),'review_count',(SELECT count(*) FROM agent_reviews r WHERE r.agent_id=u.id))) FROM properties p JOIN cities c ON c.id=p.city_id JOIN states s ON s.id=p.state_id LEFT JOIN areas a ON a.id=p.area_id JOIN users u ON u.id=p.agent_id LEFT JOIN agent_profiles ap ON ap.user_id=u.id WHERE p.slug=$1 AND (p.status='active' OR p.agent_id=$2 OR $3)").bind(slug).bind(owner.as_ref().map(|u|u.id)).bind(owner.as_ref().is_some_and(|u|u.role=="admin")).fetch_one(pool).await?;
    Ok(row)
}
pub async fn save(
    pool: &PgPool,
    user: &auth::User,
    path: Option<Uuid>,
    body: &Listing,
) -> Result<Value, ApiError> {
    body.validate()?;
    if body.lister_relationship == "authorized_agent"
        && user.role != "agent"
        && user.role != "admin"
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Only an agent account can list on behalf of an owner",
        ));
    }
    let mut tx = pool.begin().await?;
    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cities c WHERE c.id=$1 AND c.state_id=$2 AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM areas a WHERE a.id=$3 AND a.city_id=c.id)))").bind(body.city_id).bind(body.state_id).bind(body.area_id).fetch_one(&mut *tx).await?;
    if !valid {
        return Err(bad("Choose a valid state, city and area"));
    }
    let mut amenity_ids = body.amenity_ids.clone();
    amenity_ids.sort_unstable();
    amenity_ids.dedup();
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM amenities WHERE id=ANY($1)")
        .bind(&amenity_ids)
        .fetch_one(&mut *tx)
        .await?;
    if count != amenity_ids.len() as i64 {
        return Err(bad("Choose valid amenities"));
    }
    let id = path.unwrap_or_else(Uuid::new_v4);
    if path.is_some() {
        let owner: Uuid =
            sqlx::query_scalar("SELECT agent_id FROM properties WHERE id=$1 FOR UPDATE")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        if owner != user.id && user.role != "admin" {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "You do not own this property",
            ));
        }
        sqlx::query(
            "UPDATE property_verification_applications
             SET status='withdrawn',reviewed_at=now()
             WHERE property_id=$1 AND status IN ('pending','approved')",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
    }
    let mut prepared_images = Vec::with_capacity(body.images.len());
    for image in &body.images {
        match image {
            ListingImage::External(url) => {
                prepared_images.push((url.clone(), None, None));
            }
            ListingImage::Managed { upload_id, url } => {
                let upload: Option<(String, String)> = sqlx::query_as(
                    "SELECT public_id,secure_url FROM image_uploads WHERE id=$1 AND secure_url=$2 AND ((user_id=$3 AND status='uploaded') OR (property_id=$4 AND status='attached'))",
                )
                .bind(upload_id)
                .bind(url)
                .bind(user.id)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
                let (public_id, secure_url) = upload.ok_or_else(|| {
                    bad("An uploaded photo is unavailable or belongs to another account")
                })?;
                prepared_images.push((secure_url, Some(public_id), Some(*upload_id)));
            }
        }
    }
    let selected_upload_ids = prepared_images
        .iter()
        .filter_map(|(_, _, upload_id)| *upload_id)
        .collect::<Vec<_>>();
    let removed_uploads: Vec<(Uuid, String)> = if path.is_some() {
        sqlx::query_as(
            "SELECT upload_id,public_id FROM property_images WHERE property_id=$1 AND upload_id IS NOT NULL AND NOT (upload_id=ANY($2))",
        )
        .bind(id)
        .bind(&selected_upload_ids)
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };
    let mut prepared_videos = Vec::with_capacity(body.videos.len());
    for video in &body.videos {
        match video {
            ListingVideo::External(url) => {
                let kind = if url.contains("youtube.com/") || url.contains("youtu.be/") {
                    "youtube"
                } else {
                    "external"
                };
                prepared_videos.push((url.clone(), kind, None, None));
            }
            ListingVideo::Managed { upload_id, url } => {
                let upload: Option<(String, String)> = sqlx::query_as(
                    "SELECT public_id,secure_url FROM image_uploads WHERE id=$1 AND secure_url=$2 AND resource_type='video' AND ((user_id=$3 AND status='uploaded') OR (property_id=$4 AND status='attached'))",
                )
                .bind(upload_id)
                .bind(url)
                .bind(user.id)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
                let (public_id, secure_url) = upload.ok_or_else(|| {
                    bad("An uploaded video is unavailable or belongs to another account")
                })?;
                prepared_videos.push((secure_url, "upload", Some(public_id), Some(*upload_id)));
            }
        }
    }
    let selected_video_upload_ids = prepared_videos
        .iter()
        .filter_map(|(_, _, _, upload_id)| *upload_id)
        .collect::<Vec<_>>();
    let removed_video_uploads: Vec<(Uuid, String)> = if path.is_some() {
        sqlx::query_as(
            "SELECT upload_id,public_id FROM property_videos WHERE property_id=$1 AND upload_id IS NOT NULL AND NOT (upload_id=ANY($2))",
        )
        .bind(id)
        .bind(&selected_video_upload_ids)
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };
    let slug = format!(
        "{}-{}",
        body.title
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-")
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect::<String>(),
        id
    );
    // The public pin is derived here, on the server, from the precise pin and
    // the chosen precision. A client cannot supply its own "public" coordinates.
    let pin = body.pin()?;
    let published = pin.map(|pin| pin.published(&body.location_precision));
    let saved_slug: String = sqlx::query_scalar(
        "INSERT INTO properties(
            id,agent_id,title,slug,description,listing_type,lister_relationship,property_type,
            price,rental_period,service_charge,caution_deposit,agency_fee,legal_fee,other_fees,
            fees_note,available_from,bedrooms,bathrooms,size_sqm,state_id,city_id,area_id,address,
            latitude,longitude,public_latitude,public_longitude,location_precision,
            coordinates_source,coordinates_updated_at,title_document)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
                $23,$24,$25,$26,$27,$28,$29,
                CASE WHEN $25::numeric IS NULL THEN NULL ELSE 'lister_pin' END,
                CASE WHEN $25::numeric IS NULL THEN NULL ELSE now() END,$30)
         ON CONFLICT(id) DO UPDATE SET
            title=EXCLUDED.title,description=EXCLUDED.description,
            listing_type=EXCLUDED.listing_type,lister_relationship=EXCLUDED.lister_relationship,
            property_type=EXCLUDED.property_type,price=EXCLUDED.price,
            title_document=EXCLUDED.title_document,
            rental_period=EXCLUDED.rental_period,service_charge=EXCLUDED.service_charge,
            caution_deposit=EXCLUDED.caution_deposit,agency_fee=EXCLUDED.agency_fee,
            legal_fee=EXCLUDED.legal_fee,other_fees=EXCLUDED.other_fees,
            fees_note=EXCLUDED.fees_note,available_from=EXCLUDED.available_from,
            bedrooms=EXCLUDED.bedrooms,bathrooms=EXCLUDED.bathrooms,size_sqm=EXCLUDED.size_sqm,
            state_id=EXCLUDED.state_id,city_id=EXCLUDED.city_id,area_id=EXCLUDED.area_id,
            address=EXCLUDED.address,
            -- An edit that leaves the pin out keeps the pin already on record.
            latitude=COALESCE(EXCLUDED.latitude,properties.latitude),
            longitude=COALESCE(EXCLUDED.longitude,properties.longitude),
            public_latitude=COALESCE(EXCLUDED.public_latitude,properties.public_latitude),
            public_longitude=COALESCE(EXCLUDED.public_longitude,properties.public_longitude),
            location_precision=EXCLUDED.location_precision,
            coordinates_source=CASE
                WHEN EXCLUDED.latitude IS NOT NULL THEN 'lister_pin'
                ELSE properties.coordinates_source END,
            coordinates_updated_at=CASE
                WHEN EXCLUDED.latitude IS NOT NULL THEN now()
                ELSE properties.coordinates_updated_at END,
            -- Editing the facts of a listing withdraws its verified badge, and
            -- restarts the availability clock.
            is_verified=false,
            availability_confirmed_at=CASE
                WHEN properties.status='active' THEN now()
                ELSE properties.availability_confirmed_at END,
            updated_at=now()
         RETURNING slug",
    )
    .bind(id)
    .bind(user.id)
    .bind(body.title.trim())
    .bind(slug)
    .bind(body.description.trim())
    .bind(&body.listing_type)
    .bind(&body.lister_relationship)
    .bind(&body.property_type)
    .bind(body.price)
    .bind(&body.rental_period)
    .bind(body.service_charge)
    .bind(body.caution_deposit)
    .bind(body.agency_fee)
    .bind(body.legal_fee)
    .bind(body.other_fees)
    .bind(
        body.fees_note
            .as_deref()
            .map(str::trim)
            .filter(|note| !note.is_empty()),
    )
    .bind(body.available_from)
    .bind(body.bedrooms)
    .bind(body.bathrooms)
    .bind(body.size_sqm)
    .bind(body.state_id)
    .bind(body.city_id)
    .bind(body.area_id)
    .bind(&body.address)
    .bind(pin.map(|pin| pin.latitude))
    .bind(pin.map(|pin| pin.longitude))
    .bind(published.map(|(latitude, _)| latitude))
    .bind(published.map(|(_, longitude)| longitude))
    .bind(&body.location_precision)
    .bind(&body.title_document)
    .fetch_one(&mut *tx)
    .await?;
    // A public sale always tells the buyer which title papers to ask for.
    if body.listing_type == "sale" && body.title_document.is_none() {
        let public: bool = sqlx::query_scalar("SELECT status='active' FROM properties WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if public {
            return Err(bad(TITLE_REQUIRED));
        }
    }
    // Changing the precision without touching the pin must still change what is
    // published, so the published pin is always recomputed from the precise pin
    // on record by the same code that owns the rule.
    let stored: Option<(Option<f64>, Option<f64>)> =
        sqlx::query_as("SELECT latitude::float8,longitude::float8 FROM properties WHERE id=$1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some((Some(latitude), Some(longitude))) = stored {
        let (public_latitude, public_longitude) =
            crate::maps::Pin::new(latitude, longitude)?.published(&body.location_precision);
        sqlx::query("UPDATE properties SET public_latitude=$1,public_longitude=$2 WHERE id=$3")
            .bind(public_latitude)
            .bind(public_longitude)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM property_images WHERE property_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for (index, (url, public_id, upload_id)) in prepared_images.iter().enumerate() {
        sqlx::query("INSERT INTO property_images(id,property_id,url,public_id,upload_id,position,is_cover) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(Uuid::new_v4()).bind(id).bind(url).bind(public_id).bind(upload_id).bind(index as i16).bind(index==0).execute(&mut *tx).await?;
        if let Some(upload_id) = upload_id {
            sqlx::query("UPDATE image_uploads SET property_id=$1,status='attached',attached_at=COALESCE(attached_at,now()) WHERE id=$2")
                .bind(id)
                .bind(upload_id)
                .execute(&mut *tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM property_videos WHERE property_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for (index, (url, kind, public_id, upload_id)) in prepared_videos.iter().enumerate() {
        sqlx::query("INSERT INTO property_videos(id,property_id,url,kind,public_id,upload_id,position) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(Uuid::new_v4()).bind(id).bind(url).bind(kind).bind(public_id).bind(upload_id).bind(index as i16).execute(&mut *tx).await?;
        if let Some(upload_id) = upload_id {
            sqlx::query("UPDATE image_uploads SET property_id=$1,status='attached',attached_at=COALESCE(attached_at,now()) WHERE id=$2")
                .bind(id)
                .bind(upload_id)
                .execute(&mut *tx)
                .await?;
        }
    }
    for (upload_id, _) in &removed_uploads {
        sqlx::query(
            "UPDATE image_uploads SET property_id=NULL,status='pending_delete' WHERE id=$1",
        )
        .bind(upload_id)
        .execute(&mut *tx)
        .await?;
    }
    for (upload_id, _) in &removed_video_uploads {
        sqlx::query(
            "UPDATE image_uploads SET property_id=NULL,status='pending_delete' WHERE id=$1",
        )
        .bind(upload_id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM property_amenities WHERE property_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for amenity_id in amenity_ids {
        sqlx::query("INSERT INTO property_amenities(property_id,amenity_id) VALUES($1,$2)")
            .bind(id)
            .bind(amenity_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    for (upload_id, public_id) in removed_uploads {
        match crate::images::delete_asset(&public_id, "image").await {
            Ok(()) => {
                if let Err(error) =
                    sqlx::query("UPDATE image_uploads SET status='deleted' WHERE id=$1")
                        .bind(upload_id)
                        .execute(pool)
                        .await
                {
                    tracing::warn!(%error, %upload_id, "Photo was removed from Cloudinary but its cleanup record was not updated");
                }
            }
            Err(error) => {
                tracing::warn!(%error, %upload_id, "Removed photo remains queued for cleanup");
            }
        }
    }
    for (upload_id, public_id) in removed_video_uploads {
        match crate::images::delete_asset(&public_id, "video").await {
            Ok(()) => {
                if let Err(error) =
                    sqlx::query("UPDATE image_uploads SET status='deleted' WHERE id=$1")
                        .bind(upload_id)
                        .execute(pool)
                        .await
                {
                    tracing::warn!(%error, %upload_id, "Video was removed from Cloudinary but its cleanup record was not updated");
                }
            }
            Err(error) => {
                tracing::warn!(%error, %upload_id, "Removed video remains queued for cleanup")
            }
        }
    }
    Ok(json!({"id":id,"slug":saved_slug}))
}
const TITLE_REQUIRED: &str =
    "Edit the listing and say which title document you hold before offering it for sale";

pub async fn transition(
    pool: &PgPool,
    user: &auth::User,
    id: Uuid,
    body: &Status,
) -> Result<(), ApiError> {
    if !["draft", "active", "sold", "rented", "expired", "suspended"]
        .contains(&body.status.as_str())
    {
        return Err(bad("Invalid status"));
    }
    let mut tx = pool.begin().await?;
    let (owner, old): (Uuid, String) =
        sqlx::query_as("SELECT agent_id,status FROM properties WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if old == "suspended"
        || body.status == "suspended"
        || (user.role != "admin" && owner != user.id)
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the administrator review workflow for suspended properties",
        ));
    }
    if old == body.status {
        return Err(bad("This listing already has that status"));
    }
    // Publishing requires a listing somebody can actually act on.
    if body.status == "active" {
        let ready: Option<(bool, bool, bool)> = sqlx::query_as(
            "SELECT public_latitude IS NOT NULL,
                    EXISTS(SELECT 1 FROM property_images i WHERE i.property_id=$1),
                    listing_type<>'sale' OR title_document IS NOT NULL
             FROM properties WHERE id=$1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let (mapped, has_photo, has_title) = ready.unwrap_or((false, false, false));
        if !has_photo {
            return Err(bad("Add at least one photo before publishing"));
        }
        if !mapped {
            return Err(bad("Place the property on the map before publishing it"));
        }
        if !has_title {
            return Err(bad(TITLE_REQUIRED));
        }
    }
    sqlx::query(
        "UPDATE properties SET status=$1,updated_at=now(),
            published_at=CASE WHEN $1='active' THEN COALESCE(published_at,now()) ELSE published_at END,
            availability_confirmed_at=CASE WHEN $1='active' THEN now() ELSE availability_confirmed_at END,
            closed_reason=CASE WHEN $1 IN ('sold','rented','expired') THEN closed_reason ELSE NULL END
         WHERE id=$2",
    )
    .bind(&body.status)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO property_status_events(id,property_id,actor_id,from_status,to_status)
         VALUES($1,$2,$3,$4,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(id)
    .bind(user.id)
    .bind(&old)
    .bind(&body.status)
    .execute(&mut *tx)
    .await?;
    // A listing that is no longer available stops sharing a live location.
    if body.status != "active" {
        stop_location_shares(&mut tx, id).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn stop_location_shares(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    property: Uuid,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE inspection_location_shares
         SET stopped_at=now(),latitude=NULL,longitude=NULL,accuracy_m=NULL
         WHERE stopped_at IS NULL AND inspection_id IN
            (SELECT i.id FROM inspections i WHERE i.property_id=$1)",
    )
    .bind(property)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Reconfirm that a published listing is still available at the stated price.
///
/// This is what keeps the public listings honest, and what the console's
/// unconfirmed-listings queue measures.
pub async fn confirm_availability(
    pool: &PgPool,
    user: &auth::User,
    id: Uuid,
) -> Result<Value, ApiError> {
    let confirmed: Option<(chrono::DateTime<chrono::Utc>,)> = sqlx::query_as(
        "UPDATE properties
         SET availability_confirmed_at=now(),stale_reminder_sent_at=NULL,updated_at=now()
         WHERE id=$1 AND status='active' AND (agent_id=$2 OR $3)
         RETURNING availability_confirmed_at",
    )
    .bind(id)
    .bind(user.id)
    .bind(user.role == "admin")
    .fetch_optional(pool)
    .await?;
    let confirmed = confirmed
        .ok_or_else(|| bad("Only the lister can confirm a published listing is still available"))?;
    Ok(json!({"availability_confirmed_at": confirmed.0}))
}

/// Mark a listing as no longer available, with the reason recorded.
pub async fn close(
    pool: &PgPool,
    user: &auth::User,
    id: Uuid,
    status: &str,
    reason: &str,
) -> Result<(), ApiError> {
    if !["sold", "rented", "expired"].contains(&status) {
        return Err(bad("Choose sold, rented or no longer available"));
    }
    if !(3..=500).contains(&reason.trim().len()) {
        return Err(bad("Add a short note of 3–500 characters"));
    }
    let mut tx = pool.begin().await?;
    let current: Option<(Uuid, String)> =
        sqlx::query_as("SELECT agent_id,status FROM properties WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let (owner, old) = current.ok_or_else(|| bad("This listing is unavailable"))?;
    if owner != user.id && user.role != "admin" {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "You do not own this property",
        ));
    }
    if old == "suspended" {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the administrator review workflow for suspended properties",
        ));
    }
    sqlx::query(
        "UPDATE properties SET status=$1,closed_reason=$2,featured_until=NULL,updated_at=now()
         WHERE id=$3",
    )
    .bind(status)
    .bind(reason.trim())
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO property_status_events(id,property_id,actor_id,from_status,to_status,reason)
         VALUES($1,$2,$3,$4,$5,$6)",
    )
    .bind(Uuid::new_v4())
    .bind(id)
    .bind(user.id)
    .bind(&old)
    .bind(status)
    .bind(reason.trim())
    .execute(&mut *tx)
    .await?;
    // As with any other listing that comes down, nobody keeps sharing where
    // they are for it.
    stop_location_shares(&mut tx, id).await?;
    tx.commit().await?;
    Ok(())
}

/// The recorded lifecycle of one listing, for its own lister or an
/// administrator.
pub async fn history(pool: &PgPool, user: &auth::User, id: Uuid) -> Result<Value, ApiError> {
    let visible: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM properties WHERE id=$1 AND (agent_id=$2 OR $3))",
    )
    .bind(id)
    .bind(user.id)
    .bind(user.role == "admin")
    .fetch_one(pool)
    .await?;
    if !visible {
        return Err(ApiError(StatusCode::NOT_FOUND, "Not found"));
    }
    let data: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',e.id,'from_status',e.from_status,'to_status',e.to_status,
            'reason',e.reason,'created_at',e.created_at,
            'actor',(SELECT u.first_name || ' ' || u.last_name FROM users u WHERE u.id=e.actor_id)
         )
         FROM property_status_events e WHERE e.property_id=$1
         ORDER BY e.created_at DESC,e.id DESC LIMIT 100",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(json!({"data": data}))
}
pub async fn mine(pool: &PgPool, user_id: Uuid, page: &Page) -> Result<Value, ApiError> {
    let limit = page.limit();
    let mut query: QueryBuilder<Postgres> = QueryBuilder::new(CARD);
    query.push(" WHERE p.agent_id=").push_bind(user_id);
    if let Some((created_at, id)) = page.decoded_cursor()? {
        query
            .push(" AND (p.created_at,p.id)<(")
            .push_bind(created_at)
            .push(",")
            .push_bind(id)
            .push(")");
    }
    query
        .push(" ORDER BY p.created_at DESC,p.id DESC LIMIT ")
        .push_bind(limit + 1);
    let mut data: Vec<Value> = query.build_query_scalar().fetch_all(pool).await?;
    let more = data.len() > limit as usize;
    data.truncate(limit as usize);
    let next_cursor = if more {
        data.last().and_then(|property| {
            Some(cursor(
                property["created_at"].as_str()?,
                property["id"].as_str()?,
            ))
        })
    } else {
        None
    };
    Ok(json!({"data":data,"next_cursor":next_cursor}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_selects_a_projection_from_the_properties_table() {
        assert!(CARD.starts_with("SELECT jsonb_build_object("));
        assert!(CARD.contains(" FROM properties p JOIN cities c"));
        assert!(
            CARD.trim_end()
                .ends_with("LEFT JOIN areas a ON a.id=p.area_id")
        );
    }

    #[test]
    fn the_distance_variant_adds_a_top_level_column_not_a_nested_one() {
        let sql = card_with_distance(6.44, 3.47);
        // The distance must be concatenated onto the whole object, immediately
        // before the main FROM — not inside the cover-image subquery, which is
        // what naively splitting on the first " FROM " used to do.
        let concat_at = sql.find(" || jsonb_build_object('distance_km'").unwrap();
        let main_from = sql.find(" FROM properties p").unwrap();
        assert!(concat_at < main_from);
        let cover = sql.find("(SELECT url FROM property_images").unwrap();
        assert!(cover < concat_at);
        // One statement, one top-level FROM for the properties table.
        assert_eq!(sql.matches(" FROM properties p").count(), 1);
    }

    #[test]
    fn the_distance_expression_carries_the_centre_and_stays_parameter_free() {
        let expression = distance_expression(6.441235, 3.471235);
        assert!(expression.contains("6.441235"));
        assert!(expression.contains("3.471235"));
        assert!(expression.starts_with("round("));
        // Rounded to three decimals, so the ordering, the cursor and the
        // returned value are all the same number.
        assert!(expression.ends_with("::numeric,3)"));
        assert!(!expression.contains("$LAT"));
        assert!(!expression.contains("$LNG"));
    }

    #[test]
    fn a_negative_or_unreal_centre_never_reaches_the_statement() {
        // Formatting is Rust's own, so no request text is interpolated.
        let expression = distance_expression(-33.918861, 18.4233);
        assert!(expression.contains("-33.918861"));
        assert!(!expression.contains(';'));
        assert!(!expression.contains("--"));
    }
}
