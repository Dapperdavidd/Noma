# Dependency advisories

Reviewed 5 December 2026, against `cargo audit` with 1,617 advisories loaded.

`cargo audit` passes. The accepted advisories are listed in
[`.cargo/audit.toml`](../.cargo/audit.toml) with the same reasoning recorded
here. Anything **not** on that list fails the audit, which is the point of
keeping the list short: a new advisory in a crate NOMA actually uses will break
the build rather than blend into a long wall of known noise.

## Resolved

### h2 — unbounded empty DATA frames (RUSTSEC-2026-0258)

**Removed from the build**, rather than accepted.

`h2` 0.3 arrived through `actix-http`, because `actix-web` enables its `http2`
feature by default. NOMA does not terminate HTTP/2 itself: in production a
proxy terminates TLS and HTTP/2 and speaks HTTP/1.1 to this process. The
dependency was therefore compiled-in attack surface for a protocol the API
never serves.

`actix-web` is now declared with `default-features = false` and only the
features NOMA uses (`macros`, `cookies`, `compress-gzip`, `compress-brotli`).
`h2` is gone from `Cargo.lock` entirely, and the dependency count dropped from
330 to 317. The full test suite passes unchanged.

If NOMA is ever served without a proxy in front, HTTP/2 must be re-enabled and
this advisory reassessed.

## Accepted, with evidence

### cookie 0.16.2 — private cookie nonces can repeat across a fork (RUSTSEC-2026-0594)

*Medium, 6.5. No upgrade available without leaving actix-web 4.*

**Not reachable.** The advisory concerns the nonce used when `cookie`
encrypts a value for a private jar. NOMA never uses actix-web's signed or
private cookie jars. The session cookie carries a 32-byte random token; only
its SHA-256 hash is stored, as the primary key of the `sessions` table
(`apps/api/src/auth.rs`). No cookie value is encrypted by this crate, so there
is no nonce to repeat. The API also never calls `fork`.

`actix-web` 4.x pins `cookie` 0.16, so this clears when actix-web moves, not
before. Revisit on each actix-web upgrade.

### libsqlite3-sys 0.30.1 — SQLite CVE-2026-119375 (RUSTSEC-2026-0459)

*Medium, 6.8.*

**Not compiled.** `sqlx` is declared with `default-features = false` and only
the Postgres driver enabled. This crate belongs to the SQLite driver, which is
off, and appears in `Cargo.lock` only because Cargo records optional
dependencies of the resolved graph.

Evidence: `cargo tree -p noma-api -i libsqlite3-sys` prints
`warning: nothing to print.`

### rsa 0.9.10 — Marvin attack timing side channel (RUSTSEC-2023-0071)

*Medium, 5.9.*

**Not compiled**, for the same reason: it belongs to sqlx's MySQL driver,
which is off.

Evidence: `cargo tree -p noma-api -i rsa` prints
`warning: nothing to print.`

### chrono 0.4.45 — unmaintained (RUSTSEC-2026-0543)

*A maintenance warning, not a vulnerability.*

`chrono` is used directly for timestamps and intervals throughout the API.
Moving to `jiff` or `time` is ordinary maintenance work, not a release
blocker, and is not worth doing in the same change as a security review.

## Keeping this true

- `cargo audit` is part of the quality checks and fails on any advisory not
  listed above.
- Re-read this file on every `actix-web` or `sqlx` upgrade: two of the four
  entries exist only because of how those two crates are configured, and a
  change in either could make an accepted advisory reachable.
- "Not compiled" claims are verifiable in one command each. If `cargo tree`
  starts printing a path for `rsa` or `libsqlite3-sys`, the entry is wrong and
  the advisory is live.
