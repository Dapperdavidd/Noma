#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const file = args.find((arg) => !arg.startsWith("--")) || ".env.production";
const errors = [];
const warnings = [];

function parse(source) {
  const values = new Map();
  for (const [index, original] of source.split(/\r?\n/).entries()) {
    const line = original.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) {
      errors.push(`Line ${index + 1} is not a KEY=value setting.`);
      continue;
    }
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

function required(values, key) {
  if (!values.get(key)) errors.push(`${key} is required.`);
}

function httpsUrl(value, label) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") errors.push(`${label} must use HTTPS.`);
    if (["localhost", "127.0.0.1"].includes(parsed.hostname))
      errors.push(`${label} cannot point to a local address.`);
    return parsed;
  } catch {
    errors.push(`${label} is not a valid URL.`);
    return null;
  }
}

let values;
try {
  values = parse(readFileSync(file, "utf8"));
} catch (error) {
  console.error(`Preflight could not read ${file}: ${error.message}`);
  process.exit(1);
}

required(values, "DATABASE_URL");
required(values, "PUBLIC_APP_URL");
if (!values.get("WEB_ORIGINS") && !values.get("WEB_ORIGIN"))
  errors.push("WEB_ORIGINS or WEB_ORIGIN is required.");

const database = values.get("DATABASE_URL") || "";
if (!/^postgres(ql)?:\/\//.test(database))
  errors.push("DATABASE_URL must be a PostgreSQL URL.");
if (/postgres:\/\/noma:noma@/.test(database))
  errors.push(
    "DATABASE_URL still uses the documented development credentials.",
  );

if (/-pooler\./.test(database))
  errors.push(
    "DATABASE_URL is Neon's pooled address. Migrations take a session lock that pooling can leave held, which would hang the next deployment. Use the direct address (the same one without -pooler).",
  );
if (!values.get("CLIENT_IP_HEADER"))
  warnings.push(
    "CLIENT_IP_HEADER is not set. Behind a hosting proxy, every visitor would then share one sign-in and write allowance.",
  );
if (/^x-forwarded-for$/i.test(values.get("CLIENT_IP_HEADER") || ""))
  errors.push(
    "CLIENT_IP_HEADER cannot be X-Forwarded-For, because visitors can write to it.",
  );

const appUrl = values.get("PUBLIC_APP_URL")
  ? httpsUrl(values.get("PUBLIC_APP_URL"), "PUBLIC_APP_URL")
  : null;
const origins = (values.get("WEB_ORIGINS") || values.get("WEB_ORIGIN") || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
for (const origin of origins) httpsUrl(origin, `Web origin ${origin}`);
if (appUrl && !origins.includes(appUrl.origin))
  errors.push("PUBLIC_APP_URL must match one of the configured web origins.");

const cloudinary = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "CLOUDINARY_UPLOAD_PRESET",
];
const configuredCloudinary = cloudinary.filter((key) => values.get(key));
if (
  configuredCloudinary.length &&
  configuredCloudinary.length !== cloudinary.length
)
  errors.push(
    "Cloudinary is partially configured; provide all four Cloudinary settings.",
  );
if (!configuredCloudinary.length)
  warnings.push(
    "Cloudinary is not configured; direct photo and video uploads will be unavailable.",
  );

if (!values.get("GOOGLE_CLIENT_ID"))
  warnings.push("Google sign-in is not configured.");

const resend = values.get("RESEND_API_KEY");
const sender = values.get("EMAIL_FROM") || "";
if (resend && !sender)
  errors.push("EMAIL_FROM is required when Resend is configured.");
if (resend && sender.includes("onboarding@resend.dev"))
  warnings.push(
    "EMAIL_FROM still uses Resend's testing sender and cannot email arbitrary users.",
  );
if (!resend)
  warnings.push(
    "Resend is not configured; verification and recovery email delivery will be unavailable.",
  );

// Maps. Tiles need no credentials, so the checks here are about a deployment
// that has deliberately changed provider or turned maps off, and about the
// optional geocoding key.
const styleUrl = values.get("MAP_STYLE_URL");
if (styleUrl) {
  const parsed = httpsUrl(styleUrl, "MAP_STYLE_URL");
  // The content security policy is derived from this origin, so a path-only or
  // relative value would silently fall back to the public tile host.
  if (parsed && !parsed.pathname.endsWith(".json") && parsed.pathname === "/")
    warnings.push(
      "MAP_STYLE_URL has no path; most tile servers expect a style URL such as /styles/bright.",
    );
  warnings.push(
    "MAP_STYLE_URL points at a tile provider other than the default. Confirm that style declares the attribution its sources require, and set MAP_ATTRIBUTION only if it does not.",
  );
}
if (values.get("MAP_TILES_DISABLED") === "true")
  warnings.push(
    "MAP_TILES_DISABLED is true, so no maps will be drawn; search falls back to list views and listers must type coordinates.",
  );
else if (values.get("MAP_TILES_DISABLED"))
  errors.push('MAP_TILES_DISABLED must be "true" or be left unset.');

if (!values.get("GEOAPIFY_API_KEY"))
  warnings.push(
    "GEOAPIFY_API_KEY is not set, so address search in the listing form is unavailable. Maps still work; listers place pins by tapping the map, using their location, or typing coordinates.",
  );

// Paid features are deliberately off before launch, so this is a statement of
// where things stand rather than a problem to fix.
if (!values.get("PAYSTACK_SECRET_KEY"))
  warnings.push(
    "Paystack is not configured, so nothing can be charged. This is the intended state until paid products are approved.",
  );

// Console settings are optional, but a value outside the accepted range is
// silently ignored by the API, which is worth catching before deployment.
for (const [key, min, max] of [
  ["ADMIN_SECOND_FACTOR_HOURS", 1, 24],
  ["ADMIN_REAUTH_MINUTES", 1, 240],
  ["RATE_LIMIT_AUTH_MAX", 1, 100_000],
  ["RATE_LIMIT_WRITE_MAX", 1, 100_000],
]) {
  const raw = values.get(key);
  if (!raw) continue;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    errors.push(`${key} must be a whole number between ${min} and ${max}.`);
}
if (Number(values.get("RATE_LIMIT_WRITE_MAX") || 0) > 5_000)
  warnings.push(
    "RATE_LIMIT_WRITE_MAX is very high for production; that value is intended for the integration suite.",
  );

if (values.get("COOKIE_SECURE") && values.get("COOKIE_SECURE") !== "true")
  errors.push("COOKIE_SECURE must be true for production.");
if (values.get("COOKIE_SECURE") === "false")
  errors.push(
    "COOKIE_SECURE=false also disables HSTS and secure cookies; it is for local development only.",
  );

console.log(`NOMA production preflight: ${file}`);
for (const message of errors) console.error(`ERROR: ${message}`);
for (const message of warnings) console.warn(`WARNING: ${message}`);
if (!errors.length && (!strict || !warnings.length)) {
  console.log(
    warnings.length
      ? `Core configuration passed with ${warnings.length} warning(s).`
      : "All production configuration checks passed.",
  );
  process.exit(0);
}
process.exit(1);
