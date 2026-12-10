use serde::Serialize;
use std::time::Duration;

#[derive(Clone)]
pub struct EmailClient {
    http: reqwest::Client,
    api_key: Option<String>,
    sender: String,
    app_url: String,
}

/// One saved-search alert, named rather than passed as a row of positional
/// strings that are easy to transpose.
pub struct SavedSearchAlert<'a> {
    pub search_name: &'a str,
    pub summary: &'a str,
    /// Title, price and path for each listing to name in the email.
    pub listings: &'a [(String, String, String)],
    /// How many further matches there are beyond the ones listed.
    pub more: usize,
    pub search_path: &'a str,
    pub unsubscribe_token: &'a str,
}

#[derive(Serialize)]
struct Message<'a> {
    from: &'a str,
    to: [&'a str; 1],
    subject: &'a str,
    html: String,
}

impl EmailClient {
    pub fn from_env() -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("valid email HTTP client"),
            api_key: std::env::var("RESEND_API_KEY")
                .ok()
                .filter(|value| !value.trim().is_empty()),
            sender: std::env::var("EMAIL_FROM")
                .unwrap_or_else(|_| "NOMA <onboarding@resend.dev>".into()),
            app_url: std::env::var("PUBLIC_APP_URL")
                .unwrap_or_else(|_| "http://localhost:5173".into())
                .trim_end_matches('/')
                .to_owned(),
        }
    }

    pub fn configured(&self) -> bool {
        self.api_key.is_some()
    }

    async fn send(&self, to: &str, subject: &str, html: String) -> Result<(), String> {
        let key = self
            .api_key
            .as_deref()
            .ok_or_else(|| "RESEND_API_KEY is not configured".to_owned())?;
        let response = self
            .http
            .post("https://api.resend.com/emails")
            .bearer_auth(key)
            .json(&Message {
                from: &self.sender,
                to: [to],
                subject,
                html,
            })
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(format!("Resend returned status {}", response.status()))
        }
    }

    pub async fn verification(&self, to: &str, token: &str) -> Result<(), String> {
        let link = format!("{}/verify-email?token={}", self.app_url, token);
        self.send(
            to,
            "Verify your NOMA email",
            format!(
                "<h1>Welcome to NOMA</h1><p>Confirm your email address to secure your account.</p><p><a href=\"{link}\">Verify email</a></p><p>This link expires in 24 hours.</p>"
            ),
        )
        .await
    }

    pub async fn password_reset(&self, to: &str, token: &str) -> Result<(), String> {
        let link = format!("{}/reset-password?token={}", self.app_url, token);
        self.send(
            to,
            "Reset your NOMA password",
            format!(
                "<h1>Reset your password</h1><p>A password reset was requested for your NOMA account.</p><p><a href=\"{link}\">Choose a new password</a></p><p>This link expires in one hour. Ignore this email if you did not request it.</p>"
            ),
        )
        .await
    }

    pub async fn admin_invitation(&self, to: &str, token: &str, level: &str) -> Result<(), String> {
        let link = format!("{}/console/accept?token={}", self.app_url, token);
        self.send(
            to,
            "You have been invited to the NOMA console",
            format!(
                "<h1>NOMA administrator access</h1><p>An owner invited this email address to the NOMA console with <strong>{}</strong> access.</p><p><a href=\"{}\">Accept the invitation</a></p><p>You must be signed in to NOMA with this email address to accept, and you will be asked to set up a second factor before the console opens. This invitation expires in 72 hours.</p><p>If you were not expecting this, ignore this email and tell the person who runs NOMA.</p>",
                escape_html(level),
                escape_html(&link)
            ),
        )
        .await
    }

    /// New listings matching a saved search.
    ///
    /// Carries a one-click link that stops this search's alerts without signing
    /// in, because an unsubscribe that demands a password is not one. Listing
    /// titles come from people, so every one is escaped.
    pub async fn saved_search(&self, to: &str, alert: &SavedSearchAlert<'_>) -> Result<(), String> {
        let SavedSearchAlert {
            search_name,
            summary,
            listings,
            more,
            search_path,
            unsubscribe_token,
        } = *alert;
        let subject = if listings.len() == 1 {
            format!("1 new property for \u{201c}{search_name}\u{201d}")
        } else {
            format!(
                "{} new properties for \u{201c}{search_name}\u{201d}",
                listings.len() + more
            )
        };
        let items: String = listings
            .iter()
            .map(|(title, price, path)| {
                format!(
                    "<li><a href=\"{}{}\">{}</a> \u{2014} {}</li>",
                    escape_html(&self.app_url),
                    escape_html(path),
                    escape_html(title),
                    escape_html(price)
                )
            })
            .collect();
        let remainder = if more > 0 {
            format!("<p>And {more} more.</p>")
        } else {
            String::new()
        };
        let stop = format!(
            "{}/saved-searches/unsubscribe?token={}",
            self.app_url,
            urlencode(unsubscribe_token)
        );
        self.send(
            to,
            &subject,
            format!(
                "<h1>New for \u{201c}{}\u{201d}</h1>\
                 <p>You asked to hear about {}.</p>\
                 <ul>{}</ul>{}\
                 <p><a href=\"{}{}\">See all matches on NOMA</a></p>\
                 <p style=\"font-size:12px;color:#555\">\
                 <a href=\"{}\">Stop alerts for this search</a>, \
                 or manage every saved search from your NOMA account.</p>",
                escape_html(search_name),
                escape_html(summary),
                items,
                remainder,
                escape_html(&self.app_url),
                escape_html(search_path),
                escape_html(&stop)
            ),
        )
        .await
    }

    pub async fn activity(
        &self,
        to: &str,
        subject: &str,
        heading: &str,
        detail: &str,
        path: &str,
    ) -> Result<(), String> {
        let link = format!("{}{}", self.app_url, path);
        self.send(
            to,
            subject,
            format!(
                "<h1>{}</h1><p>{}</p><p><a href=\"{}\">Open NOMA</a></p><p>You can change activity-email preferences from your NOMA account.</p>",
                escape_html(heading),
                escape_html(detail),
                escape_html(&link)
            ),
        )
        .await
    }
}

/// Percent-encode a value for use in a query string. Unsubscribe tokens are
/// generated from an alphabet that needs no encoding, but a link in an email is
/// the last place to rely on that staying true.
fn urlencode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    use super::escape_html;

    #[test]
    fn activity_email_content_is_escaped() {
        assert_eq!(
            escape_html("<script>'home' & \"more\"</script>"),
            "&lt;script&gt;&#39;home&#39; &amp; &quot;more&quot;&lt;/script&gt;"
        );
    }
}
