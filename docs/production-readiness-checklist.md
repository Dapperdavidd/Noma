# NOMA production readiness checklist

Updated 4 December 2026. This is the release checklist for inviting unrestricted public users. Check an item only after evidence from the deployed environment exists. Items marked **existing foundation** are implemented locally but still require production testing. The [launch audit](launch-readiness-audit-2026-12-04.md) records the evidence and current limits.

## 1. Product and real inventory

- [ ] Recruit a first group of legitimate owners, agents, and property managers. Confirm their identities and permission to advertise.
- [ ] Publish a useful initial catalog of real, currently available properties in the chosen launch areas. Remove expired, duplicate, misleading, and unauthorized listings.
- [ ] Require a clear title, usable description, property type, sale/rent/short-let category, correct location, asking price, rental period, contact details, and quality photos. Make actual availability and last confirmation visible.
- [ ] Show full move-in cost: rent, agency fee, legal fee, caution/deposit, service charge, and recurring costs where applicable. Distinguish nightly short-let totals from annual rent and sale price.
- [ ] Establish a process to reconfirm availability, edit prices, mark rented/sold/unavailable, archive stale listings, and resolve duplicate advertiser claims.
- [ ] Replace or continue prominently labelling all illustrative homepage images and cards. Have usage rights for production imagery.
- [ ] Confirm every public action works with real inventory: Discover, category tabs, filters, sorting, saved properties, listing details, photos/video/YouTube, agent profile, WhatsApp contact, inquiry, inspection booking, reporting, and review.
- [ ] Add saved searches and new-listing alerts if the initial users need them. Define opt-in and unsubscribe behavior.
- [ ] Add useful no-results states, error recovery, loading states, and help text across forms and search.

## 2. Property map and meeting locations

- [ ] Capture or geocode verified property coordinates, resolve inaccurate addresses, and let a lister correct a pin before publication. The database has latitude/longitude fields, but the listing flow does not yet fill or display them.
- [ ] Add map/list toggle to Discover, pins within the current search, map-bounds search, clustering, price labels, and a map on property details.
- [ ] Offer optional "near me" search only after the user's location permission. Offer directions without requiring NOMA to retain a person's location history.
- [ ] Use an approximate public pin where a precise residence location could expose occupants. Make the precision policy clear to listers and seekers.
- [ ] For confirmed inspections, record the time and meeting point. Reveal precise meeting instructions only to the two participants when appropriate.
- [ ] If live location sharing is added, require each participant to turn it on for that appointment, limit visibility to the other participant, allow immediate stop, and automatically expire it. Never show people on a public map.
- [ ] Choose a map renderer, geocoding service, directions approach, tile provider, attribution, budget, and usage monitoring. OpenStreetMap data is reusable with attribution, but its volunteer tile server is not a production uptime guarantee. See [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/).

## 3. Private owner/admin site

- [x] **Existing foundation:** `/admin` is role checked in the UI and API, with moderation queues, user suspension, verification decisions, and operational counts.
- [ ] Build a separate admin frontend on a private host or restricted path with no public navigation link. Do not load the admin interface into the public app bundle if separation is the intended product design.
- [ ] Keep the admin host out of search indexes, sitemaps, public links, and marketing. Add `noindex` and appropriate crawler controls, while recognizing these do not secure it or make it literally untraceable.
- [ ] Make admin accounts invitation-only. You, as owner, approve each named person. The private URL never grants permissions by itself and must remain safe if forwarded.
- [ ] Add strong second-factor sign-in for every administrator, with secure recovery and a procedure to revoke a lost device or compromised account.
- [ ] Enforce all permissions in the API on every request. Define owner, moderator/support, finance, and read-only roles so invitees see only what their duties require.
- [ ] Add admin session limits, session/device list, immediate revocation, reauthentication for sensitive actions, rate limits, and alerts for unusual sign-ins.
- [ ] Keep an append-only record of who changed a listing, verified a person/property, suspended an account, viewed sensitive evidence, issued a refund, changed a price/plan, or invited another admin.
- [ ] Protect verification documents and sensitive user records behind authenticated access. Set retention and deletion rules. Never put private documents at publicly guessable static URLs.
- [ ] Let the owner view users, agents, listings, reports, inspections, uploads, payments, refunds, revenue, and system health. Label metrics precisely: active sessions are not the same as people online now; gross successful charges are not net revenue.
- [ ] Test anonymous, seeker, agent, moderator, finance, and owner permissions against both pages and raw API endpoints. A discovered URL must not disclose data.

## 4. Revenue and commercial records

- [ ] Approve the launch business model: free standard listings; paid featured placement and agent plans only after their benefits, terms, prices, and ranking disclosure are final. Never sell a verification badge.
- [ ] Decide whether NOMA charges users for anything at launch. Keep seeking/contacting free unless a separately justified offer is approved.
- [ ] Define the products, price in kobo, duration, renewal/cancellation, entitlement, expiry, promotions, and what happens when a listing is removed.
- [x] **Existing foundation:** Paystack checkout, purchase records, webhook settlement, and feature entitlements exist locally; final prices and real-provider verification do not.
- [ ] Store an immutable snapshot of product, price, currency, payer, property, provider reference, and terms at purchase time. Preserve an event trail for initialization, success, failure, reversal, refund, and manual adjustment.
- [ ] Confirm payment server-side before granting benefits. Add webhook replay protection, idempotency, current signature support, and a recovery process for missed events. Paystack's [payment flow](https://paystack.com/docs/v2/payments/concepts/payment-flow) requires confirmation before delivering value.
- [ ] Issue receipts/invoices as appropriate, show purchase history to the payer, support cancellation and refund requests, and define who can approve or execute refunds.
- [ ] Reconcile NOMA purchases against Paystack transactions and settlements daily. Flag unmatched, stuck, refunded, and disputed items. Export monthly revenue, refunds, provider fees, and tax/accounting records for review.
- [ ] Keep a separate lead timeline: listing, seeker, agent, contact channel, inquiry, inspection request/confirmation/completion, outcome, timestamps, and who changed status. Do not claim WhatsApp conversations or off-platform deal completion that NOMA cannot observe.
- [ ] Defer sales/rental commissions until there is a written fee agreement, a verifiable deal event, a collection mechanism, refunds/disputes, and a practical way to handle off-platform deals.

## 5. Identity, privacy, trust, and safety

- [ ] Prove Google sign-in and email/password sign-in, verification, password reset, logout, account closure, and session revocation on the final HTTPS origin.
- [ ] Verify a transactional email sender that can reach real users. Test delivery, bounces, spam placement, retries, and message templates. Resend's development sender is only suitable for limited testing.
- [ ] Publish reviewed privacy notice, terms of use, listing standards, verification criteria, paid-placement disclosure, refund policy, support contact, and complaint/takedown route.
- [ ] Review Nigeria Data Protection Act obligations with qualified local counsel, including personal/location/identity data, retention, access/deletion requests, third-party processors, and whether NDPC registration applies. See the [Nigeria Data Protection Commission](https://ndpc.gov.ng/).
- [ ] Define how agent and property verification evidence is checked, who may see it, how badges are revoked, and how appeals work. Keep agent verification distinct from property verification and paid visibility.
- [ ] Define response times and staffing for fraud reports, impersonation, fake photos, wrong addresses, harassment, and payment disputes. Make urgent takedown possible.
- [ ] Limit exposed phone numbers and exact meeting/home locations to the minimum needed. Allow users to control profile contact fields and location sharing.
- [ ] Have image/video rights and content moderation rules. Validate media type/size and provider cleanup; test malicious or oversized uploads.

## 6. Security and engineering

- [ ] Resolve or document with evidence the four remaining Rust dependency advisories; keep Rust and npm dependency scans in CI.
- [ ] Perform a focused independent security review of authorization, account recovery, uploads, payment webhooks, admin invitations, personal-data exports, and location sharing.
- [ ] Review server-side input validation, origin and cookie settings, TLS, security headers, secret handling, and protection against enumeration, spam, scraping, and mass upload.
- [ ] Put distributed rate limits and abuse rules at the production edge. The API's limiter is process local.
- [ ] Use separate least-privilege database, media, email, and payment credentials for production; rotate and remove secrets when staff access changes. Never place secret keys in the browser or repository.
- [ ] Apply database migrations with a controlled release process and rollback plan. Keep schema changes compatible while old and new versions overlap.
- [ ] Test a clean install, production build, CI pipeline, and deploy from a specific reviewed commit. Protect the production branch and restrict deployment credentials.
- [ ] Add purposeful tests for map privacy, admin invitation/role boundaries, reconciliation, refunds, and the deployed payment flow as those features are built.

## 7. Hosting, backups, monitoring, and release

- [ ] Choose production domain/hosting and cost budget. A provider subdomain may support a private pilot, but public email delivery and a durable production presence need a deliberate plan.
- [ ] Use HTTPS for public web, API, and admin; configure exact origins, secure cookies, Google origin, sender, media, and Paystack webhook for those final addresses.
- [ ] Use managed PostgreSQL with encrypted connections, restricted runtime role, backups, and point-in-time recovery. Choose recovery-time and data-loss objectives.
- [ ] Restore a backup into a separate environment and document how long recovery took. Snapshot before risky migrations.
- [ ] Retain structured request logs with correlation IDs and protect logs from exposing credentials, identity documents, or unnecessary location data.
- [ ] Alert on downtime/readiness, error spikes, database saturation, failed email, upload cleanup, stuck payment, webhook failures, open fraud reports, and overdue verification queues.
- [ ] Keep a runbook for incidents, secret leaks, takedowns, payment disputes, data restore, deploy rollback, and emergency admin lockout.
- [ ] Load test realistic concurrent search, listing, media, and contact traffic. Monitor map-tile/geocoding and media cost before broad promotion.
- [ ] Release to a small pilot first, observe issues and support load, fix them, then expand access with measurable launch criteria.

## 8. UI, accessibility, acquisition, and analytics

- [ ] Test all user and admin pages on common Android/iPhone sizes and desktop browsers, including slow networks, denied location, failed uploads, empty results, long text, and no JavaScript where relevant.
- [ ] Audit keyboard navigation, focus, labels, contrast, screen-reader announcements, motion settings, form errors, and touch targets.
- [ ] Add per-listing title/description, social cards, structured data where appropriate, sitemap/robots rules, and an index policy for public versus admin pages.
- [ ] Add privacy-aware funnel metrics: visits, search, result views, contact attempts, inquiries, completed inspections, new/active listings, conversion to paid plans, churn, support response, and complaints. Define retention and access to the data.
- [ ] Create public help content explaining search, fees, verification badges, agent contact, inspection safety, reports, and payment boundaries.
- [ ] Prepare agent onboarding, listing-quality guidance, support scripts, and a launch-area acquisition plan. Track fresh inventory and response quality, not just registered-user count.

## 9. Owner decisions required before public launch

- [ ] Confirm the legal business identity, public support contact, launch cities, and who operates support/moderation.
- [ ] Choose production host/domain, spending cap, recovery objectives, and map/email providers.
- [ ] Name the first owner admin and any invitees with their duties and permission levels.
- [ ] Approve product prices, paid ranking rules, refunds, accounting/tax handling, and whether commissions remain deferred.
- [ ] Approve the privacy, terms, verification, location-sharing, and takedown policies after appropriate review.

## Release decision

Open unrestricted registration only when every applicable item in sections 1–8 has a named owner, a completion record or explicit scope decision, and production evidence. Items in section 9 require the product owner's real-world input. A private URL is an additional privacy measure for admin access, not a substitute for identity and permission checks; [OWASP recommends authorization on every request](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
