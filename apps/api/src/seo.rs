//! Public discovery: robots rules, a sitemap of published listings, and
//! per-listing search and social previews.
//!
//! The web application is a single page, so a crawler that does not run
//! JavaScript would otherwise see the same title and description on every
//! listing. When the API is serving the built site it rewrites the handful of
//! tags in `index.html` that matter for one listing before sending it. The
//! administrator console is excluded from all of it.

use actix_web::{HttpRequest, HttpResponse, http::header, web};
use sqlx::PgPool;

fn public_origin() -> String {
    std::env::var("PUBLIC_APP_URL")
        .unwrap_or_else(|_| "http://localhost:5173".into())
        .trim_end_matches('/')
        .to_owned()
}

/// Escape for an HTML attribute or text node. Listing titles are written by
/// members of the public, so nothing from a listing reaches the page unescaped.
fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn single_line(value: &str, limit: usize) -> String {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= limit {
        return collapsed;
    }
    let mut truncated: String = collapsed.chars().take(limit.saturating_sub(1)).collect();
    // Prefer cutting at a word boundary so the preview does not end mid-word.
    if let Some(space) = truncated.rfind(' ')
        && space > limit / 2
    {
        truncated.truncate(space);
    }
    format!("{truncated}…")
}

/// Crawler rules.
///
/// The console is disallowed, and so is every authenticated area, because none
/// of it is useful in a search result and some of it should not be indexed at
/// all. A disallow rule is a request, not access control: the console is
/// protected by authorisation, and this only keeps it out of search results.
pub async fn robots() -> HttpResponse {
    let origin = public_origin();
    HttpResponse::Ok()
        .content_type("text/plain; charset=utf-8")
        .insert_header((header::CACHE_CONTROL, "public, max-age=3600"))
        .body(format!(
            "User-agent: *\n\
             Allow: /$\n\
             Allow: /properties\n\
             Allow: /discover\n\
             Allow: /agents\n\
             Allow: /help\n\
             Disallow: /console\n\
             Disallow: /admin\n\
             Disallow: /account\n\
             Disallow: /dashboard\n\
             Disallow: /saved\n\
             Disallow: /notifications\n\
             Disallow: /billing\n\
             Disallow: /login\n\
             Disallow: /join\n\
             Disallow: /reset-password\n\
             Disallow: /verify-email\n\
             Disallow: /forgot-password\n\
             Disallow: /api/\n\
             \n\
             Sitemap: {origin}/sitemap.xml\n"
        ))
}

const SITEMAP_LIMIT: i64 = 20_000;

pub async fn sitemap(pool: web::Data<PgPool>) -> HttpResponse {
    let origin = public_origin();
    let listings: Vec<(String, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
        "SELECT slug,GREATEST(updated_at,COALESCE(published_at,updated_at))
         FROM properties WHERE status='active'
         ORDER BY COALESCE(published_at,updated_at) DESC LIMIT $1",
    )
    .bind(SITEMAP_LIMIT)
    .fetch_all(pool.get_ref())
    .await
    .unwrap_or_default();

    let mut body = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
    );
    for (path, priority) in [
        ("/", "1.0"),
        ("/discover", "0.9"),
        ("/properties", "0.9"),
        ("/help", "0.5"),
        ("/help/fees", "0.4"),
        ("/help/verification", "0.4"),
        ("/help/inspections", "0.4"),
        ("/help/safety", "0.4"),
        ("/help/privacy", "0.4"),
        ("/help/terms", "0.4"),
    ] {
        body.push_str(&format!(
            "  <url><loc>{}{}</loc><priority>{priority}</priority></url>\n",
            escape(&origin),
            escape(path)
        ));
    }
    for (slug, changed) in listings {
        body.push_str(&format!(
            "  <url><loc>{}/properties/{}</loc><lastmod>{}</lastmod><priority>0.8</priority></url>\n",
            escape(&origin),
            escape(&slug),
            changed.format("%Y-%m-%d")
        ));
    }
    body.push_str("</urlset>\n");
    HttpResponse::Ok()
        .content_type("application/xml; charset=utf-8")
        .insert_header((header::CACHE_CONTROL, "public, max-age=900"))
        .body(body)
}

/// The preview tags for one listing.
pub struct Preview {
    pub title: String,
    pub description: String,
    pub image: Option<String>,
    pub canonical: String,
    pub structured_data: String,
}

pub(crate) fn naira(kobo_free_amount: i64) -> String {
    // Listing prices are stored in whole naira, not kobo.
    let mut digits = kobo_free_amount.to_string();
    let mut grouped = String::new();
    while digits.len() > 3 {
        let split = digits.len() - 3;
        grouped = format!(",{}{}", &digits[split..], grouped);
        digits.truncate(split);
    }
    format!("₦{digits}{grouped}")
}

pub async fn listing_preview(pool: &PgPool, slug: &str) -> Option<Preview> {
    // (title, description, move-in total, rental period, listing type,
    //  property type, city, state, area, cover image, verified)
    type Row = (
        String,
        String,
        i64,
        Option<String>,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        bool,
    );
    let row: Option<Row> = sqlx::query_as(
        "SELECT p.title,p.description,p.move_in_total,p.rental_period,p.listing_type,
                    p.property_type,c.name,s.name,a.name,
                    (SELECT url FROM property_images i WHERE i.property_id=p.id
                     ORDER BY i.is_cover DESC,i.position LIMIT 1),
                    p.is_verified
             FROM properties p
             JOIN cities c ON c.id=p.city_id
             JOIN states s ON s.id=p.state_id
             LEFT JOIN areas a ON a.id=p.area_id
             WHERE p.slug=$1 AND p.status='active'",
    )
    .bind(slug)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let (
        title,
        description,
        move_in_total,
        rental_period,
        listing_type,
        property_type,
        city,
        state,
        area,
        image,
        verified,
    ) = row?;
    let where_it_is = match &area {
        Some(area) => format!("{area}, {city}"),
        None => city.clone(),
    };
    let what_it_is = match listing_type.as_str() {
        "sale" => "for sale".to_owned(),
        "short_let" => "short let".to_owned(),
        _ => match &rental_period {
            Some(period) => format!("to rent per {period}"),
            None => "to rent".to_owned(),
        },
    };
    let headline = format!("{title} — {} in {where_it_is} | NOMA", naira(move_in_total));
    let summary = format!(
        "{} {what_it_is} in {where_it_is}. {}{}",
        property_type[..1].to_uppercase() + &property_type[1..],
        if verified { "Verified listing. " } else { "" },
        single_line(&description, 150)
    );
    let canonical = format!("{}/properties/{slug}", public_origin());
    // Schema.org data is included because a listing is exactly the kind of
    // thing search results render richly, and all of it is already public.
    let structured_data = serde_json::json!({
        "@context": "https://schema.org",
        "@type": "RealEstateListing",
        "name": title,
        "description": single_line(&description, 300),
        "url": canonical,
        "image": image,
        "address": {
            "@type": "PostalAddress",
            "addressLocality": where_it_is,
            "addressRegion": state,
            "addressCountry": "NG",
        },
    })
    .to_string();
    Some(Preview {
        title: headline,
        description: single_line(&summary, 300),
        image,
        canonical,
        structured_data,
    })
}

/// Rewrite the preview tags of the built `index.html` for one listing.
pub fn apply_preview(html: &str, preview: &Preview) -> String {
    let image = preview
        .image
        .as_deref()
        .filter(|url| url.starts_with("https://"));
    let mut tags = format!(
        "<title>{}</title>\
         <link rel=\"canonical\" href=\"{}\"/>\
         <meta name=\"description\" content=\"{}\"/>\
         <meta property=\"og:type\" content=\"website\"/>\
         <meta property=\"og:title\" content=\"{}\"/>\
         <meta property=\"og:description\" content=\"{}\"/>\
         <meta property=\"og:url\" content=\"{}\"/>\
         <meta name=\"twitter:card\" content=\"{}\"/>",
        escape(&preview.title),
        escape(&preview.canonical),
        escape(&preview.description),
        escape(&preview.title),
        escape(&preview.description),
        escape(&preview.canonical),
        if image.is_some() {
            "summary_large_image"
        } else {
            "summary"
        }
    );
    if let Some(image) = image {
        tags.push_str(&format!(
            "<meta property=\"og:image\" content=\"{}\"/><meta name=\"twitter:image\" content=\"{}\"/>",
            escape(image),
            escape(image)
        ));
    }
    tags.push_str(&format!(
        "<script type=\"application/ld+json\">{}</script>",
        // "</script>" would end the element early, and "<!--<script" would
        // stop it ending at all. Neither can be written without a "<".
        preview.structured_data.replace('<', "\\u003c")
    ));

    // Replace the generic title and description rather than adding a second
    // copy, then insert the rest before </head>.
    let mut output = html.to_owned();
    if let Some(start) = output.find("<title>")
        && let Some(end) = output[start..].find("</title>").map(|at| start + at + 8)
    {
        output.replace_range(start..end, "");
    }
    if let Some(start) = output.find("<meta name=\"description\"")
        && let Some(end) = output[start..].find('>').map(|at| start + at + 1)
    {
        output.replace_range(start..end, "");
    }
    match output.find("</head>") {
        Some(at) => {
            output.insert_str(at, &tags);
            output
        }
        None => format!("{tags}{output}"),
    }
}

/// Keep the console and the signed-in areas out of search results even when the
/// page itself is the same single-page shell.
pub fn private_area(path: &str) -> bool {
    const PRIVATE: [&str; 10] = [
        "/console",
        "/admin",
        "/account",
        "/dashboard",
        "/saved",
        "/saved-searches",
        "/notifications",
        "/billing",
        "/login",
        "/join",
    ];
    PRIVATE
        .iter()
        .any(|prefix| path == *prefix || path.starts_with(&format!("{prefix}/")))
}

/// Add a robots directive to the shell for a page that must not be indexed.
pub fn mark_private(html: &str) -> String {
    const TAG: &str = "<meta name=\"robots\" content=\"noindex,nofollow\"/>";
    if html.contains("name=\"robots\"") {
        return html.to_owned();
    }
    match html.find("</head>") {
        Some(at) => {
            let mut output = html.to_owned();
            output.insert_str(at, TAG);
            output
        }
        None => format!("{TAG}{html}"),
    }
}

pub fn listing_slug(path: &str) -> Option<&str> {
    let slug = path.strip_prefix("/properties/")?;
    if slug.is_empty() || slug.contains('/') {
        return None;
    }
    Some(slug)
}

pub fn wants_html(req: &HttpRequest) -> bool {
    req.headers()
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|accept| accept.contains("text/html"))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/robots.txt", web::get().to(robots))
        .route("/sitemap.xml", web::get().to(sitemap));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell() -> &'static str {
        "<!doctype html><html><head><title>NOMA — Find a place</title>\
         <meta name=\"description\" content=\"Generic copy\"/></head><body></body></html>"
    }

    fn preview() -> Preview {
        Preview {
            title: "A bright flat <script> — ₦5,000,000 | NOMA".into(),
            description: "Lovely \"home\" & garden".into(),
            image: Some("https://images.example/cover.jpg".into()),
            canonical: "https://noma.example/properties/a-flat-1".into(),
            structured_data: "{\"a\":\"</script>\"}".into(),
        }
    }

    #[test]
    fn the_generic_title_and_description_are_replaced_not_duplicated() {
        let html = apply_preview(shell(), &preview());
        assert_eq!(html.matches("<title>").count(), 1);
        assert_eq!(html.matches("name=\"description\"").count(), 1);
        assert!(!html.contains("Generic copy"));
        assert!(!html.contains("NOMA — Find a place"));
    }

    #[test]
    fn listing_text_from_the_public_is_escaped() {
        let html = apply_preview(shell(), &preview());
        assert!(!html.contains("<script> —"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("&quot;home&quot;"));
        assert!(html.contains("&amp; garden"));
        // A closing script tag inside the JSON block must not end it early.
        assert!(!html.contains("{\"a\":\"</script>\"}"));
        assert!(html.contains("\\u003c/script>"));
    }

    #[test]
    fn previews_carry_a_canonical_url_and_a_large_image_card() {
        let html = apply_preview(shell(), &preview());
        assert!(
            html.contains("rel=\"canonical\" href=\"https://noma.example/properties/a-flat-1\"")
        );
        assert!(html.contains("twitter:card\" content=\"summary_large_image"));
        assert!(html.contains("og:image\" content=\"https://images.example/cover.jpg"));
    }

    #[test]
    fn an_insecure_cover_image_is_left_out_of_the_preview() {
        let mut without = preview();
        without.image = Some("http://images.example/cover.jpg".into());
        let html = apply_preview(shell(), &without);
        assert!(!html.contains("og:image"));
        assert!(html.contains("twitter:card\" content=\"summary\""));
    }

    #[test]
    fn only_a_single_listing_path_is_treated_as_a_listing() {
        assert_eq!(listing_slug("/properties/a-flat-1"), Some("a-flat-1"));
        assert_eq!(listing_slug("/properties"), None);
        assert_eq!(listing_slug("/properties/"), None);
        assert_eq!(listing_slug("/properties/a/b"), None);
        assert_eq!(listing_slug("/discover"), None);
    }

    #[test]
    fn the_console_and_signed_in_areas_count_as_private() {
        for path in [
            "/console",
            "/console/security",
            "/admin",
            "/dashboard/new",
            "/account",
            "/saved",
            "/billing",
        ] {
            assert!(private_area(path), "{path} should be private");
        }
        for path in [
            "/",
            "/properties",
            "/properties/a-flat-1",
            "/discover",
            "/help",
        ] {
            assert!(!private_area(path), "{path} should be public");
        }
        // A public path that merely starts with the same letters is not private.
        assert!(!private_area("/consoles-of-lagos"));
        assert!(!private_area("/accounts-explained"));
    }

    #[test]
    fn private_pages_are_marked_once_as_not_for_indexing() {
        let marked = mark_private(shell());
        assert!(marked.contains("noindex,nofollow"));
        assert_eq!(mark_private(&marked).matches("name=\"robots\"").count(), 1);
    }

    #[test]
    fn descriptions_are_shortened_on_a_word_boundary() {
        let long =
            "A very spacious and bright apartment with a generous balcony overlooking the lagoon";
        let short = single_line(long, 30);
        assert!(short.chars().count() <= 30);
        assert!(short.ends_with('…'));
        assert!(!short.contains("  "));
        assert_eq!(single_line("  already\n short ", 50), "already short");
    }

    #[test]
    fn prices_are_grouped_for_reading() {
        assert_eq!(naira(0), "₦0");
        assert_eq!(naira(950), "₦950");
        assert_eq!(naira(5_000_000), "₦5,000,000");
        assert_eq!(naira(1_234_567_890), "₦1,234,567,890");
    }
}
