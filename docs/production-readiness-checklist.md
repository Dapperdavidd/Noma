# NOMA production readiness checklist

Updated 5 December 2026. This is the release checklist for inviting unrestricted public users. Check an item only after evidence from the deployed environment exists. The [launch audit](launch-readiness-audit-2026-12-04.md) records the evidence and current limits.

Three markers are used, and the difference between them matters:

- **[x] built and tested locally** — the behaviour exists, with automated tests
  covering it, and still needs proof on the deployed site.
- **[ ] built, awaiting your input** — the code is in place but the item cannot
  be finished until a decision, an account, or real inventory is supplied.
- **[ ]** — not built, or not applicable until something else lands.

Nothing here is marked complete on the strength of code alone.

## 1. Product and real inventory

- [ ] Recruit a first group of legitimate owners, agents, and property managers. Confirm their identities and permission to advertise.
- [ ] Publish a useful initial catalog of real, currently available properties in the chosen launch areas. Remove expired, duplicate, misleading, and unauthorized listings.
- [ ] Require a clear title, usable description, property type, sale/rent/short-let category, correct location, asking price, rental period, contact details, and quality photos. Make actual availability and last confirmation visible.
- [x] **Built and tested locally:** full move-in cost. A listing carries rent or price, service charge, caution deposit, agency fee, legal fee and other fees separately, with a stored total, a free-text note, and an itemised breakdown on the listing page. The listing form shows the running total as the lister types. Short-let and rental periods are shown against the price as before. *Still needs real listings to prove the fields are filled in honestly.*
- [x] **Built and tested locally:** availability and lifecycle. Published listings carry an availability-confirmed date, show it to seekers, and are reconfirmed in one press from the dashboard. A scheduled job reminds a lister after 30 days and the console lists everything unconfirmed. Marking a listing rented, sold or unavailable requires a reason, and every status change is recorded in `property_status_events`. The console surfaces likely duplicates by normalised address for a person to judge. *The process itself — who chases listers, how fast — is yours to run.*
- [ ] Replace or continue prominently labelling all illustrative homepage images and cards. Have usage rights for production imagery.
- [ ] Confirm every public action works with real inventory: Discover, category tabs, filters, sorting, saved properties, listing details, photos/video/YouTube, agent profile, WhatsApp contact, inquiry, inspection booking, reporting, and review.
- [x] **Built and tested locally:** saved searches and new-listing alerts. A seeker saves the search on screen, names it, and chooses hourly, daily or weekly. Alerts are opt-in per search and never fire for the existing catalogue: a new saved search starts from the moment it was saved. Each search advances its own watermark to the newest listing it actually reported, so nothing is sent twice and nothing published mid-check is skipped — both proven by test. Every email carries a one-click link that stops that search without signing in, there is a separate account-wide email switch, and the in-app notification is kept either way. Matching runs through the same query builder as the public search, so an alert cannot drift from what the site finds. An operator can run the pass on demand from the console when it looks stuck, which is recorded in the audit.
- [ ] Add useful no-results states, error recovery, loading states, and help text across forms and search. Empty and error states exist for search, queues and the console; a full pass over every form remains.

## 2. Property map and meeting locations

- [x] **Built and tested locally:** coordinates. The listing form places a pin by address search, by the browser's current location, by tapping or dragging the map, or by typed coordinates. A listing cannot be published without a pin. An administrator can correct a misplaced pin, and the correction is recorded.
- [x] **Built and tested locally:** map view. Search has a list/map switch, counted pin clusters that open when pressed, and a "search this area" button that runs only when pressed, so panning never silently changes the results. Each listing page has its own map, loaded only once it is scrolled to so that reading a listing on mobile data does not pay for a renderer nobody looked at.
- [x] **Built and tested locally:** "near me" and directions. Location is requested only when the person presses the button, a declined permission is treated as a normal outcome with a usable fallback, and the radius is theirs to choose. Directions open in whichever maps application the device uses. NOMA stores no seeker location at all for either feature.
- [x] **Built and tested locally:** the privacy boundary. The precise pin is kept apart from the published one, and the published one is derived on the server. A home somebody lives in may only publish an approximate pin, snapped to a ~500 m grid, so two houses on the same street collapse onto the same public point; the API refuses an exact pin for a residential category. Listing responses strip the exact coordinates for everyone but the lister and an administrator. Both the listing form and the listing page say in words which it is. *Approving this policy, including whether land and commercial may publish exactly, is yours.*
- [x] **Built and tested locally:** meeting points. The lister sets a meeting point and access instructions for an open inspection. Both are visible only to its two attendees, are never part of the public listing, and a non-participant is told the inspection does not exist.
- [x] **Built and tested locally:** location sharing, with every limit enforced on the server. It is off until pressed, allowed only for a confirmed inspection within a few hours of its time, visible only to the other attendee, capped at three hours, stoppable at once, and expired by a job *and* on every read. Only the latest position is kept, and it is erased when sharing stops, when the inspection completes or is cancelled, when the listing comes down, or when the account is suspended. There is no position history and no public map of people. *Whether to offer it at all is your decision; it is built and can be removed.*
- [x] **Built and tested locally:** maps need no vendor account, no key and no card. Tiles are OpenStreetMap-based and free to use commercially with credit, which the map draws itself, and the renderer is bundled with NOMA rather than loaded from a third party, so no external script runs in the page and the content security policy allows only the tile host. Moving to self-hosted tiles is one setting, and the security policy follows it. Address search is optional and proxied by the API, so its key stays on the server and both lookups require a signed-in account, which keeps a metered third party out of reach of anonymous traffic. Without it, pins are placed by tapping the map, by current location, or by typed coordinates. *Nothing here is waiting on you.*

## 3. Private owner/admin site

- [x] **Built and tested locally:** the console replaces `/admin` entirely. It is served under `/api/v1/console`, and the old role-checked admin endpoints and page are gone.
- [x] **Built and tested locally:** a separate interface at `/console` with its own shell, absent from every public menu, the sitemap and the footer. *It is still part of one bundle. Serving it from a separate host is a hosting decision and is listed in your own tasks; the authorisation below does not depend on it.*
- [x] **Built and tested locally:** `robots.txt` disallows the console, the API and every signed-in area; the sitemap excludes them; and the console is served `noindex,nofollow`. Treated throughout as hygiene, not security.
- [x] **Built and tested locally:** invitation-only access. An owner invites one email address; the invitation expires in 72 hours, can be revoked before use, and can only be claimed by a signed-in account whose own verified email matches it. A forwarded link grants nothing. Membership is read from `admin_members` on every request, and a non-member — signed out, an ordinary user, or guessing the address — is told the resource does not exist.
- [x] **Built and tested locally:** a TOTP second factor, verified against the RFC 6238 reference vectors, with one single-use recovery code shown once. The console answers nothing else until it is enrolled. Failed codes lock the check after five attempts. Every device is listed with its network and last use and can be revoked individually or all at once.
- [x] **Built and tested locally:** four levels — owner, moderation and support, finance, read-only — each named at the handler that needs it. A finance administrator cannot reach moderation queues or submitted evidence; a moderator cannot reach payments; a read-only member cannot change anything. Tested by calling the endpoints directly, not only through the pages.
- [x] **Built and tested locally:** a confirmed second factor keeps a console session usable for twelve hours rather than the seven days of the public cookie, and granting access, suspending an account, approving verification, correcting evidence and recording a refund each require it to have been confirmed in the last fifteen minutes. The console can be locked without signing out of NOMA. Second-factor attempts are rate limited, and a confirmation from an unrecognised device or by recovery code raises a notification and an email.
- [x] **Built and tested locally:** `admin_audit_events` records each of those, including who opened an evidence queue. The database refuses updates and deletes on it, so a recorded action cannot be edited away through the application — proven in tests by a direct statement with full table rights. `billing_events` has the same guarantee for money.
- [ ] **Built, awaiting your input:** evidence is behind the console's evidence capability, a fresh second factor, and an audit entry per read. *Retention and deletion periods are a policy decision and are not yet set. Where submitted documents are stored is part of your media-provider decision.*
- [x] **Built and tested locally:** the overview counts accounts, listings, demand, queues, media and access, with service health alongside. "Active users" is gone: the figure is `signed_in_accounts`, labelled as accounts holding an unexpired session and carrying a note saying it is not a count of people browsing. Payments are reported as gross receipts, refunds and net recorded separately, with a note that none of it is profit or a substitute for reconciling against the provider.
- [ ] Test anonymous, seeker, agent, moderator, finance, and owner permissions against both pages and raw API endpoints. A discovered URL must not disclose data.

## 4. Revenue and commercial records

- [ ] **Built, awaiting your approval:** every paid product now ships switched off. Listing a property and contacting a lister are free, the products endpoint says why rather than showing an empty list, and checkout refuses. Turning a product on is a deliberate database change per product, after you approve its price and terms. Verification is not a purchasable product and never will be.
- [ ] Decide whether NOMA charges users for anything at launch. Keep seeking/contacting free unless a separately justified offer is approved.
- [ ] Define the products, price in kobo, duration, renewal/cancellation, entitlement, expiry, promotions, and what happens when a listing is removed.
- [x] **Built and tested locally:** Paystack checkout, purchase records, webhook settlement and entitlements. *Per your decision, Paystack is deferred until after launch: no account is needed, no key is set, and nothing can be charged until you set one.*
- [x] **Built and tested locally:** a purchase snapshots the product name, price, duration and terms as they were at that moment, so a later price change cannot rewrite what somebody was charged, and every state change is appended to `billing_events`, which the database will not let anyone edit or delete.
- [ ] Confirm payment server-side before granting benefits. Add webhook replay protection, idempotency, current signature support, and a recovery process for missed events. Paystack's [payment flow](https://paystack.com/docs/v2/payments/concepts/payment-flow) requires confirmation before delivering value.
- [ ] **Built, awaiting your input:** purchase history is visible to the payer, and a finance administrator records a refund with a reason, which withdraws the promotion or entitlement it paid for and says plainly that the money itself moves in the provider's dashboard. *Receipt and invoice format, and who may approve a refund, are yours to decide.*
- [ ] Reconcile NOMA purchases against Paystack transactions and settlements daily. Flag unmatched, stuck, refunded, and disputed items. Export monthly revenue, refunds, provider fees, and tax/accounting records for review.
- [x] **Built and tested locally:** inquiries and inspections each keep their own recorded history with actor, status, channel, note and timestamps. The channel records only where the lister said the conversation continued, and both the interface and the API response state that NOMA records what happened on NOMA and does not know the contents of a WhatsApp or phone conversation.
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
- [ ] Review server-side input validation, origin and cookie settings, TLS, security headers, secret handling, and protection against enumeration, spam, scraping, and mass upload. **Built:** a content security policy allowing exactly the hosts used for maps, sign-in, uploads, fonts and video embeds and nothing else; framing refused; geolocation limited to NOMA itself; referrer and permissions policies; HSTS when serving over HTTPS. *The rest still needs checking against the deployed origin.*
- [ ] Put distributed rate limits and abuse rules at the production edge. The API's limiter is process local, and now also covers the console's second-factor endpoint, but it is still per process and not a substitute for an edge limit.
- [ ] Use separate least-privilege database, media, email, and payment credentials for production; rotate and remove secrets when staff access changes. Never place secret keys in the browser or repository.
- [ ] Apply database migrations with a controlled release process and rollback plan. Keep schema changes compatible while old and new versions overlap.
- [ ] Test a clean install, production build, CI pipeline, and deploy from a specific reviewed commit. Protect the production branch and restrict deployment credentials.
- [x] **Built and tested locally:** integration tests cover map privacy, the approximate-pin boundary, map and distance paging, console invitation and level boundaries called directly as well as through the pages, the append-only administrative record, meeting-point and location-sharing visibility, refunds, and paid features staying closed. Rust unit tests cover the pin rule, the TOTP implementation against its reference vectors, the capability matrix, the content security policy, and the listing-card SQL. *Reconciliation against the provider and the deployed payment flow remain, and depend on a Paystack account.*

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
- [x] **Built and tested locally:** every public and signed-in page passes an automated WCAG 2.1 AA audit (axe-core) with no serious or critical violations, run as part of the test suite so a regression fails the build. Beyond the rule engine, the suite now asserts the things a rule engine cannot see: the first tab stop is a working skip link, tabbing never gets stuck, every focusable control shows a visible focus ring, a listing opens and its form fills by keyboard alone, nothing scrolls sideways at 320 CSS pixels, text survives 200%, `prefers-reduced-motion` stops every animation, and each page has one `main`, one `h1` and its own title. Writing those tests found four real defects, now fixed: there was no skip link anywhere, the home page's heading and search sat outside `main` so the skip link jumped past them, the sign-in and join pages each had two first-level headings, and three pages shared one title. *Still yours, on the deployed site: a screen-reader pass, a keyboard-only day, and real devices in sunlight. `docs/accessibility.md` has the script for each.*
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
