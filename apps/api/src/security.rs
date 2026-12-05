use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

/// Per-process guardrail. Trust only the socket peer, never arbitrary forwarding headers.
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
/// The response headers that constrain what a page served by NOMA may do.
///
/// Each allowance below exists for one named feature. Anything not listed is
/// refused, so a script injected through a listing title or an uploaded file
/// name has nowhere to send what it reads.
/// `transport_security` adds HSTS. It is only meaningful over HTTPS and is
/// actively unhelpful for a local HTTP setup, so the caller decides.
pub fn security_headers(transport_security: bool) -> Vec<(&'static str, String)> {
    // Apple serves MapKit JS from its own hosts and runs part of it in a web
    // worker created from a blob, so both are allowed explicitly rather than by
    // relaxing the whole policy.
    const APPLE: &str =
        "https://cdn.apple-mapkit.com https://*.apple-mapkit.com https://*.apple.com";
    const GOOGLE: &str = "https://accounts.google.com";

    let policy = [
        "default-src 'self'".to_owned(),
        format!("script-src 'self' blob: {APPLE} {GOOGLE} https://apis.google.com"),
        format!("connect-src 'self' {APPLE} {GOOGLE} https://api.cloudinary.com"),
        // Listing photography is served by an image host, and the style sheet
        // for the web fonts is loaded from Google Fonts.
        format!("img-src 'self' data: blob: https: {APPLE}"),
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com".to_owned(),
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
        assert!(policy.contains("https://cdn.apple-mapkit.com"));
        assert!(policy.contains("blob:"));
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
