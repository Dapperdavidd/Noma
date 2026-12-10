# NOMA launch runbook

## Release gate

1. Create a private production environment file from `.env.example`. Do not copy development database credentials.
2. Run `npm run preflight -- /absolute/path/to/production.env --strict`. The command reports setting names only and never prints their values.
3. Confirm the production Google client includes the exact public HTTPS origin.
4. Leave `PAYSTACK_SECRET_KEY` unset. Paid products ship switched off, so nothing can be charged, and the products endpoint tells customers that listing and contact are free. Set a key and activate a product only after its price, duration, benefit, cancellation and refund terms are approved. Register `/api/v1/billing/webhooks/paystack` only on the final HTTPS origin.
5. Verify a Resend sending domain before inviting users outside the account that owns the Resend project.
6. Maps need no account and no key: tiles come from OpenFreeMap, and the required OpenStreetMap credit is drawn by the map itself. Leave `MAP_STYLE_URL` and `MAP_ATTRIBUTION` unset unless you move to your own tile server, in which case set both together — the content security policy follows `MAP_STYLE_URL`, and the tile licence requires the credit to match the provider. Optionally set `GEOAPIFY_API_KEY` to turn on address search in the listing form; without it listers place pins by tapping the map, by using their current location, or by typing coordinates. Both geocoding endpoints require a signed-in account, so the free daily allowance cannot be spent by anonymous traffic.

## Creating the first console owner

A fresh database has no administrators, and the console grants access only to a
member of `admin_members`, so there is deliberately no way in through the public
site. Do this once:

1. Register normally on the deployed site with the address that will own NOMA,
   and verify the email.
2. Set `CONSOLE_OWNER_EMAIL` to that address and restart the API once. The log
   will say whether it granted access, could not find the account, or found the
   address unverified.
3. Open `/console`. It will ask you to enrol an authenticator app and will show
   a recovery code once — store it in a password manager, not in this
   repository and not in a chat.
4. Remove `CONSOLE_OWNER_EMAIL` and restart.

The setting is ignored as soon as an active owner exists, so it cannot later be
used to add an owner or take an existing one over. Every other administrator is
created by an owner inviting a named email address from `/console/administrators`.
Verified behaviour: with no setting nothing is granted; an unverified account is
refused; a verified account becomes an owner with the grant written to the
administrative record; and pointing the setting at a different account once an
owner exists does nothing.

## Database and backup gate

- Use managed PostgreSQL with encrypted connections, point-in-time recovery and a restricted runtime role.
- Take a provider snapshot before every release that contains migrations.
- Restore the latest backup into a separate database at least once before launch. A backup is not considered working until a restore succeeds.
- Record the restore duration and the latest recoverable time. Choose recovery objectives with the product owner.
- The API currently runs migrations during startup. Deploy one API instance first and wait for `/ready` before increasing replicas, so multiple instances do not race through rollout.

## Rollout

1. Build immutable images from the reviewed Git commit.
2. Run backend checks, the frontend production build and the Playwright suite in CI.
3. Deploy the API with one instance. Wait for `/health` and `/ready` to return HTTP 200.
4. Deploy the web image and confirm `/api/` is same-origin through Nginx.
5. Increase API replicas only after the first instance completed migrations and became ready.
6. Run the smoke checks below from a real browser on the public URL.

## Smoke checks

- Create a disposable user, verify the email and sign in again.
- Search sale, rent and short-let listings on desktop and mobile widths.
- Create a draft with one photo and video, publish it, edit it and return it to draft.
- Send an inquiry and an inspection request from a second disposable account; confirm both in-app notifications.
- Confirm Google sign-in on the exact public origin.
- In Paystack test mode, purchase a featured placement and confirm one webhook activates it once.
- Confirm a signed-out visitor, an ordinary account and an agent account all receive HTTP 404 — not 403 — from `/api/v1/console/session` and `/api/v1/console/metrics`, called directly rather than through the pages. The console must not confirm its own existence.
- Open the console as owner, confirm the second factor, then check that locking it closes the console without signing you out of NOMA.
- Invite a second administrator at a level below owner and confirm they cannot reach what that level excludes.
- Place a listing pin by address search, confirm the public listing shows an approximate pin for a home, and confirm the exact coordinates are absent from the public API response.
- Check `robots.txt` disallows `/console`, that `sitemap.xml` excludes it, and that the console page is served `noindex`.
- Confirm a `Content-Security-Policy` header is present on the public origin and that maps, Google sign-in, uploads and video embeds all still work under it.
- Run `npm run check:mobile` against the deployed origin to confirm no page scrolls sideways on a phone.
- Close the disposable accounts and confirm their sessions stop working.

## Monitoring and response

- Route structured API logs to retained storage and index `X-Request-Id`.
- Alert on sustained 5xx responses, readiness failures, database connection exhaustion, webhook failures and abnormal authentication rejection rates.
- Monitor pending upload cleanup, open reports, verification queue age and payment records stuck in `initialized`.
- Keep the edge proxy's distributed request limits enabled. The API limiter is an instance-local guardrail.

## Rollback

- Roll web assets back to the previous immutable image when the API contract remains compatible.
- Roll the API back only when the previous binary supports the migrated schema. Database migrations are forward-only; never delete columns or restore an old snapshot during a live rollback without a reviewed recovery plan.
- For a bad data migration, stop writes, preserve logs, take a fresh snapshot and restore or repair using a rehearsed database procedure.
- After rollback, repeat readiness and the critical sign-in, search and listing smoke checks.

## Inputs still owned by the product owner

The production domain and host, legal business identity, privacy-policy jurisdiction, support contact, final prices, refund rules, commission model and recovery objectives require owner decisions. Add those before opening registration to the public.
