use actix_web::http::header::{HeaderMap, HeaderName};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr},
    sync::Mutex,
    time::{Duration, Instant},
};

/// The address a request came from.
///
/// Behind a hosting proxy every request arrives from the proxy's own address,
/// so limiting by socket peer would put every visitor in one shared bucket and
/// a handful of sign-ins would lock everybody out. `CLIENT_IP_HEADER` names the
/// one header the proxy in front of this deployment always overwrites. It is
/// unset by default, because a header no proxy controls is written by the
/// client and would let anyone choose their own address.
///
/// `X-Forwarded-For` is refused as a value: proxies usually append to it, so its
/// first entry is whatever the client sent.
#[derive(Clone, Debug, Default)]
pub struct ClientAddress {
    header: Option<HeaderName>,
}

impl ClientAddress {
    fn new(configured: Option<&str>) -> Self {
        let header = configured
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .and_then(|value| HeaderName::from_bytes(value.as_bytes()).ok())
            .filter(|name| name.as_str() != "x-forwarded-for");
        Self { header }
    }

    pub fn from_env() -> Self {
        let configured = std::env::var("CLIENT_IP_HEADER").ok();
        let resolved = Self::new(configured.as_deref());
        if resolved.header.is_none() && configured.is_some_and(|value| !value.trim().is_empty()) {
            tracing::warn!("CLIENT_IP_HEADER is not usable and is being ignored");
        }
        resolved
    }

    pub fn resolve(&self, headers: &HeaderMap, peer: Option<IpAddr>) -> Option<IpAddr> {
        self.header
            .as_ref()
            .and_then(|name| headers.get(name))
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse().ok())
            .or(peer)
    }
}

/// One subscriber is usually handed a whole IPv6 /64, so counting single IPv6
/// addresses would let them start a fresh allowance at will.
fn bucket_address(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(address) => match address.to_ipv4_mapped() {
            Some(mapped) => IpAddr::V4(mapped),
            None => {
                let [a, b, c, d, ..] = address.segments();
                IpAddr::V6(Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
            }
        },
    }
}

/// Per-process guardrail, keyed by the address [`ClientAddress`] resolves.
/// A production reverse proxy should apply distributed limits before forwarding traffic.
pub struct RateLimiter {
    buckets: Mutex<HashMap<(IpAddr, bool), (Instant, u32)>>,
    authentication_limit: u32,
    write_limit: u32,
}
impl Default for RateLimiter {
    fn default() -> Self {
        Self {
            buckets: Mutex::default(),
            authentication_limit: 30,
            write_limit: 120,
        }
    }
}
impl RateLimiter {
    fn limit_from_env(name: &str, fallback: u32) -> u32 {
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|value| (1..=100_000).contains(value))
            .unwrap_or(fallback)
    }

    pub fn from_env() -> Self {
        Self {
            buckets: Mutex::default(),
            authentication_limit: Self::limit_from_env("RATE_LIMIT_AUTH_MAX", 30),
            // Requests that change something, per minute, per client address.
            // An integration suite legitimately exceeds the production value,
            // so it is configurable rather than compiled in.
            write_limit: Self::limit_from_env("RATE_LIMIT_WRITE_MAX", 120),
        }
    }

    pub fn allow(&self, ip: IpAddr, authentication: bool) -> bool {
        let ip = bucket_address(ip);
        let now = Instant::now();
        let window = if authentication {
            Duration::from_secs(900)
        } else {
            Duration::from_secs(60)
        };
        let limit = if authentication {
            self.authentication_limit
        } else {
            self.write_limit
        };
        let Ok(mut buckets) = self.buckets.lock() else {
            return false;
        };
        if buckets.len() >= 10_000 {
            buckets.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(900));
            if buckets.len() >= 10_000 && !buckets.contains_key(&(ip, authentication)) {
                return false;
            }
        }
        let entry = buckets.entry((ip, authentication)).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0)
        }
        if entry.1 >= limit {
            return false;
        }
        entry.1 += 1;
        true
    }
}
/// The origin the browser fetches map tiles from.
///
/// Derived from the configured style URL so that self-hosting the tiles keeps
/// the policy correct without a second setting to remember. Anything that is
/// not a parseable absolute URL falls back to the public tile host rather than
/// widening the policy.
const DEFAULT_TILE_ORIGIN: &str = "https://tiles.openfreemap.org";

/// Pure so it can be tested without touching the process environment, which
/// every other test in this binary shares.
fn tile_origin_of(configured: Option<&str>) -> String {
    let Some(value) = configured
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| value.split_once("://"))
        .and_then(|(scheme, rest)| {
            let host = rest.split('/').next().unwrap_or_default();
            (matches!(scheme, "https" | "http") && !host.is_empty())
                .then(|| format!("{scheme}://{host}"))
        })
    else {
        return DEFAULT_TILE_ORIGIN.to_owned();
    };
    value
}

fn tile_origin() -> String {
    tile_origin_of(std::env::var("MAP_STYLE_URL").ok().as_deref())
}

/// The response headers that constrain what a page served by NOMA may do.
///
/// Each allowance below exists for one named feature. Anything not listed is
/// refused, so a script injected through a listing title or an uploaded file
/// name has nowhere to send what it reads.
/// `transport_security` adds HSTS. It is only meaningful over HTTPS and is
/// actively unhelpful for a local HTTP setup, so the caller decides.
pub fn security_headers(transport_security: bool) -> Vec<(&'static str, String)> {
    // Maps are drawn in the page by MapLibre, which is bundled with the app, so
    // no third-party script is allowed for them. What it does need is the tile
    // host it fetches styles, tiles, glyphs and sprites from, and a web worker
    // created from a blob. Address search is proxied through this API, so the
    // geocoder is not an origin the page ever talks to.
    let tiles = tile_origin();
    const GOOGLE: &str = "https://accounts.google.com";

    let policy = [
        "default-src 'self'".to_owned(),
        format!("script-src 'self' blob: {GOOGLE} https://apis.google.com"),
        format!("connect-src 'self' {tiles} {GOOGLE} https://api.cloudinary.com"),
        // Listing photography is served by an image host, and the style sheet
        // for the web fonts is loaded from Google Fonts.
        format!("img-src 'self' data: blob: https: {tiles}"),
        // Google's sign-in button brings its own style sheet.
        format!("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com {GOOGLE}"),
        "font-src 'self' https://fonts.gstatic.com".to_owned(),
        "media-src 'self' blob: https:".to_owned(),
        // Property walkthroughs embed YouTube; Google sign-in uses its own frame.
        format!("frame-src https://www.youtube-nocookie.com https://www.youtube.com {GOOGLE}"),
        "worker-src 'self' blob:".to_owned(),
        "child-src 'self' blob:".to_owned(),
        "object-src 'none'".to_owned(),
        "base-uri 'self'".to_owned(),
        "form-action 'self'".to_owned(),
        // NOMA is never framed by another site, so a clickjacked console or
        // listing page is not possible.
        "frame-ancestors 'none'".to_owned(),
        "upgrade-insecure-requests".to_owned(),
    ]
    .join("; ");

    let mut headers = vec![
        ("Content-Security-Policy", policy),
        ("X-Content-Type-Options", "nosniff".to_owned()),
        ("X-Frame-Options", "DENY".to_owned()),
        (
            "Referrer-Policy",
            "strict-origin-when-cross-origin".to_owned(),
        ),
        // Location is used only when somebody presses a button asking for it,
        // and never by an embedded third party.
        (
            "Permissions-Policy",
            "geolocation=(self), camera=(), microphone=(), payment=(), usb=()".to_owned(),
        ),
        (
            "Cross-Origin-Opener-Policy",
            "same-origin-allow-popups".to_owned(),
        ),
        ("Cache-Control", "no-store".to_owned()),
    ];
    if transport_security {
        headers.push((
            "Strict-Transport-Security",
            "max-age=31536000; includeSubDomains".to_owned(),
        ));
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_content_policy_allows_each_feature_the_product_actually_uses() {
        let headers = security_headers(true);
        let policy = headers
            .iter()
            .find(|(name, _)| *name == "Content-Security-Policy")
            .map(|(_, value)| value.clone())
            .expect("a content security policy is always sent");
        // Maps, sign-in, uploads, fonts and video embeds.
        assert!(policy.contains("https://tiles.openfreemap.org"));
        assert!(policy.contains("blob:"));
        // The map renderer ships with the app; no third-party script origin is
        // allowed for it, and the geocoder is proxied rather than called here.
        assert!(!policy.contains("apple"));
        assert!(!policy.contains("geoapify"));
        assert!(policy.contains("https://accounts.google.com"));
        assert!(policy.contains("https://api.cloudinary.com"));
        assert!(policy.contains("https://fonts.gstatic.com"));
        assert!(policy.contains("https://www.youtube-nocookie.com"));
        // And the parts that close things off.
        assert!(policy.contains("object-src 'none'"));
        assert!(policy.contains("frame-ancestors 'none'"));
        assert!(policy.contains("base-uri 'self'"));
        assert!(!policy.contains("unsafe-eval"));
        assert!(!policy.contains("script-src 'self' 'unsafe-inline'"));
    }

    #[test]
    fn a_self_hosted_tile_origin_replaces_the_public_one_in_the_policy() {
        // Only the origin, never the path.
        assert_eq!(
            tile_origin_of(Some("https://tiles.noma.example/styles/x.json")),
            "https://tiles.noma.example"
        );
        assert_eq!(
            tile_origin_of(Some("http://localhost:8081/styles/x.json")),
            "http://localhost:8081"
        );
        // Anything that is not a usable absolute URL must not widen the policy.
        for bad in [
            "tiles.noma.example",
            "",
            "   ",
            "ftp://tiles.example",
            "https://",
        ] {
            assert_eq!(tile_origin_of(Some(bad)), DEFAULT_TILE_ORIGIN, "{bad}");
        }
        assert_eq!(tile_origin_of(None), DEFAULT_TILE_ORIGIN);
    }

    #[test]
    fn transport_security_is_only_sent_when_asked_for() {
        let name = "Strict-Transport-Security";
        assert!(!security_headers(false).iter().any(|(key, _)| *key == name));
        assert!(security_headers(true).iter().any(|(key, _)| *key == name));
    }

    #[test]
    fn location_is_permitted_for_noma_only() {
        let headers = security_headers(true);
        let permissions = headers
            .iter()
            .find(|(name, _)| *name == "Permissions-Policy")
            .map(|(_, value)| value.clone())
            .expect("a permissions policy is always sent");
        assert!(permissions.contains("geolocation=(self)"));
        assert!(permissions.contains("camera=()"));
        assert!(permissions.contains("microphone=()"));
    }

    #[test]
    fn the_write_limit_is_configurable_and_bounded() {
        // A missing or nonsensical value falls back rather than removing the
        // limit, and an absurd value is refused.
        assert_eq!(
            RateLimiter::limit_from_env("NOMA_UNSET_LIMIT_NAME", 120),
            120
        );
        let limiter = RateLimiter {
            buckets: Mutex::default(),
            authentication_limit: 30,
            write_limit: 2,
        };
        let ip = "10.0.0.1".parse().unwrap();
        assert!(limiter.allow(ip, false));
        assert!(limiter.allow(ip, false));
        assert!(!limiter.allow(ip, false));
        // The authentication bucket is counted separately.
        assert!(limiter.allow(ip, true));
    }

    #[test]
    fn a_named_proxy_header_separates_visitors_who_share_one_socket_peer() {
        let peer = Some("10.0.0.9".parse().unwrap());
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("cf-connecting-ip"),
            "102.89.1.7".parse().unwrap(),
        );
        let trusted = ClientAddress::new(Some("CF-Connecting-IP"));
        assert_eq!(
            trusted.resolve(&headers, peer),
            Some("102.89.1.7".parse().unwrap())
        );
        // Not configured: the header is the client's own claim, so it is ignored.
        assert_eq!(ClientAddress::new(None).resolve(&headers, peer), peer);
        // Missing or malformed: fall back to the peer rather than to no limit.
        assert_eq!(trusted.resolve(&HeaderMap::new(), peer), peer);
        headers.insert(
            HeaderName::from_static("cf-connecting-ip"),
            "not-an-address".parse().unwrap(),
        );
        assert_eq!(trusted.resolve(&headers, peer), peer);
    }

    #[test]
    fn a_forwarding_chain_a_client_can_write_to_is_never_trusted() {
        let peer = Some("10.0.0.9".parse().unwrap());
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("x-forwarded-for"),
            "1.2.3.4".parse().unwrap(),
        );
        let refused = ClientAddress::new(Some("X-Forwarded-For"));
        assert_eq!(refused.resolve(&headers, peer), peer);
    }

    #[test]
    fn one_ipv6_network_shares_one_allowance() {
        let first: IpAddr = "2001:db8:1:2::1".parse().unwrap();
        let second: IpAddr = "2001:db8:1:2:ffff::9".parse().unwrap();
        let elsewhere: IpAddr = "2001:db8:1:3::1".parse().unwrap();
        assert_eq!(bucket_address(first), bucket_address(second));
        assert_ne!(bucket_address(first), bucket_address(elsewhere));
        let mapped: IpAddr = "::ffff:102.89.1.7".parse().unwrap();
        assert_eq!(
            bucket_address(mapped),
            "102.89.1.7".parse::<IpAddr>().unwrap()
        );
    }

    #[test]
    fn bounds_authentication_attempts_and_separates_clients() {
        let limiter = RateLimiter::default();
        let ip = "127.0.0.1".parse().unwrap();
        for _ in 0..30 {
            assert!(limiter.allow(ip, true))
        }
        assert!(!limiter.allow(ip, true));
        assert!(limiter.allow(ip, false));
        assert!(limiter.allow("127.0.0.2".parse().unwrap(), true));
    }
}
