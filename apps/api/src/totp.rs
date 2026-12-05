//! Time-based one-time passwords (RFC 6238) for administrator sign-in.
//!
//! Authenticator applications are near-universally built around HMAC-SHA1 with
//! 30-second steps and six digits, so those are the parameters used here.

use hmac::{Hmac, Mac};
use rand::RngCore;
use sha1::Sha1;

type HmacSha1 = Hmac<Sha1>;

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS: u64 = 30;
const DIGITS: u32 = 6;
const SECRET_BYTES: usize = 20;
/// Accept the neighbouring steps so a phone clock that drifts by a few seconds
/// does not lock an administrator out of their own console.
const TOLERATED_STEPS: i64 = 1;

pub fn encode_base32(bytes: &[u8]) -> String {
    let mut encoded = String::new();
    for chunk in bytes.chunks(5) {
        let mut buffer = [0u8; 5];
        buffer[..chunk.len()].copy_from_slice(chunk);
        let bits = u64::from_be_bytes([
            0, 0, 0, buffer[0], buffer[1], buffer[2], buffer[3], buffer[4],
        ]);
        let characters = (chunk.len() * 8).div_ceil(5);
        for index in 0..characters {
            let shift = 35 - index * 5;
            encoded.push(ALPHABET[((bits >> shift) & 0x1f) as usize] as char);
        }
    }
    encoded
}

pub fn decode_base32(value: &str) -> Option<Vec<u8>> {
    let mut bits = 0u64;
    let mut pending = 0u32;
    let mut bytes = Vec::new();
    for character in value.chars().filter(|character| *character != '=') {
        let upper = character.to_ascii_uppercase() as u8;
        let index = ALPHABET.iter().position(|entry| *entry == upper)?;
        bits = (bits << 5) | index as u64;
        pending += 5;
        if pending >= 8 {
            pending -= 8;
            bytes.push(((bits >> pending) & 0xff) as u8);
        }
    }
    Some(bytes)
}

pub fn generate_secret() -> String {
    let mut bytes = [0u8; SECRET_BYTES];
    rand::thread_rng().fill_bytes(&mut bytes);
    encode_base32(&bytes)
}

fn code_at(secret: &[u8], counter: u64) -> Option<String> {
    let mut mac = HmacSha1::new_from_slice(secret).ok()?;
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let binary = u32::from_be_bytes([
        digest[offset] & 0x7f,
        digest[offset + 1],
        digest[offset + 2],
        digest[offset + 3],
    ]);
    let modulus = 10u32.pow(DIGITS);
    Some(format!(
        "{:0width$}",
        binary % modulus,
        width = DIGITS as usize
    ))
}

/// Compare without an early return so the duration of a failed check does not
/// depend on how many leading digits were correct.
fn equal(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut difference = 0u8;
    for (a, b) in left.bytes().zip(right.bytes()) {
        difference |= a ^ b;
    }
    difference == 0
}

fn verify_at(secret_base32: &str, supplied: &str, unix_seconds: u64) -> bool {
    let supplied = supplied.trim().replace(' ', "");
    if supplied.len() != DIGITS as usize || !supplied.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    let Some(secret) = decode_base32(secret_base32).filter(|secret| secret.len() >= 10) else {
        return false;
    };
    let step = (unix_seconds / STEP_SECONDS) as i64;
    (-TOLERATED_STEPS..=TOLERATED_STEPS).any(|offset| {
        let counter = step.saturating_add(offset);
        counter >= 0
            && code_at(&secret, counter as u64).is_some_and(|expected| equal(&expected, &supplied))
    })
}

pub fn verify(secret_base32: &str, supplied: &str) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    verify_at(secret_base32, supplied, now)
}

/// The URI an authenticator application reads from a QR code or accepts pasted.
pub fn provisioning_uri(secret_base32: &str, account: &str) -> String {
    let encode = |value: &str| {
        value
            .bytes()
            .map(|byte| {
                if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                    (byte as char).to_string()
                } else {
                    format!("%{byte:02X}")
                }
            })
            .collect::<String>()
    };
    format!(
        "otpauth://totp/NOMA%20console:{}?secret={}&issuer=NOMA%20console&algorithm=SHA1&digits={}&period={}",
        encode(account),
        secret_base32,
        DIGITS,
        STEP_SECONDS
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base32_round_trips_and_matches_rfc_4648_vectors() {
        assert_eq!(encode_base32(b"foobar"), "MZXW6YTBOI");
        assert_eq!(decode_base32("MZXW6YTBOI").unwrap(), b"foobar");
        let secret = generate_secret();
        assert_eq!(secret.len(), 32);
        assert_eq!(decode_base32(&secret).unwrap().len(), SECRET_BYTES);
    }

    #[test]
    fn matches_the_rfc_6238_sha1_reference_codes() {
        // RFC 6238 appendix B uses the ASCII secret "12345678901234567890".
        let secret = encode_base32(b"12345678901234567890");
        assert_eq!(code_at(b"12345678901234567890", 1).unwrap(), "287082");
        assert!(verify_at(&secret, "287082", 59));
        assert!(verify_at(&secret, "081804", 1_111_111_109));
    }

    #[test]
    fn accepts_neighbouring_steps_but_rejects_distant_and_malformed_codes() {
        let secret = encode_base32(b"12345678901234567890");
        assert!(verify_at(&secret, "287082", 59 + 30));
        assert!(verify_at(&secret, "287082", 59 - 30));
        assert!(!verify_at(&secret, "287082", 59 + 120));
        assert!(!verify_at(&secret, "28708", 59));
        assert!(!verify_at(&secret, "28708a", 59));
        assert!(!verify_at(&secret, "", 59));
        assert!(!verify_at("not base32 at all!", "287082", 59));
    }

    #[test]
    fn provisioning_uri_escapes_the_account_name() {
        let uri = provisioning_uri("ABCDEFGHIJKLMNOP", "owner+test@noma.example");
        assert!(uri.contains("owner%2Btest%40noma.example"));
        assert!(uri.contains("secret=ABCDEFGHIJKLMNOP"));
        assert!(uri.contains("digits=6"));
    }
}
