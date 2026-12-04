# NOMA production work split

Updated 4 December 2026. This divides the [full production checklist](production-readiness-checklist.md) by who does the work. The third group means recurring work **after** a safe deployment and launch; it is not permission to postpone the production checks in groups one and two. Some tasks have a build step and a real-world owner step, so both are listed.

## 1. Work to ask AI to build and test

AI can implement these in the repository, write tests, run local checks, and push reviewed commits. Deployed verification may still need access to your accounts or a disposable test account.

### Product

- Improve the listing form and data model for complete prices, fees, deposits, rental periods, availability, and last-confirmed dates.
- Add listing status transitions for rented/sold/unavailable, stale-listing reminders, duplicate detection tools, and quality checks.
- Finish responsive Discover, filters, sorting, saved homes, details, media previews, profiles, inquiries, inspections, reports, reviews, and useful empty/error states.
- Add saved searches and alerts if chosen for launch, with opt-in and unsubscribe.
- Build public help pages, per-listing search/social metadata, structured data where appropriate, and public sitemap rules.

### Maps and meetings

- Add coordinate entry or geocoding, lister pin correction, approximate public coordinates, map/list search, map bounds, grouped pins, property detail map, directions, and optional "near me" permission flow.
- Add private inspection meeting points and navigation. If approved, build time-limited, participant-only live location sharing with explicit start/stop and automatic expiry.
- Add attribution, map usage monitoring, privacy tests, and a replaceable tile/geocoding provider configuration.

### Private owner/admin site

- Build a separate admin interface with no public navigation or indexing, while keeping server-side authorization on every endpoint. A private address alone must never grant access.
- Build owner-controlled invitations, individual admin accounts, stronger second-factor sign-in, account recovery, revocation, and role levels for owner, moderation/support, finance, and read-only access.
- Add session/device management, sensitive-action reauthentication, unusual-login alerts, and append-only records for admin actions and document access.
- Secure verification evidence and user records; build moderation, verification, report, user, listing, inspection, upload, revenue, refund, and service-health views with accurately named metrics.
- Test every admin role and anonymous access against pages and direct API requests.

### Money and record keeping

- Implement final product catalog, plan benefits, duration, expiry, cancellation, ranking labels, and pricing **after you approve them**.
- Extend purchase records with immutable price/terms snapshots, event history, receipts, refunds/reversals, accounting exports, and provider reconciliation.
- Update Paystack signature handling, payment confirmation, replay/idempotency protection, and missed-event recovery; test with Paystack test mode before live mode.
- Add a separate lead and inspection timeline with contact channel, status, owner, and timestamps. Do not fabricate off-platform deal outcomes.
- Leave commissions out until a separate, approved agreement and verifiable collection process exist.

### Reliability, security, and polish

- Resolve or document dependency advisories; review authorization, recovery, uploads, webhooks, secret handling, spam, scraping, rate limits, and location privacy.
- Build distributed edge protections, observability hooks, safe logs, alerts, backup/restore scripts, migration/rollback procedures, and deployment automation.
- Add mobile, cross-browser, accessibility, keyboard, slow-network, denied-location, failed-upload, performance, and load tests.
- Add privacy-aware product funnel metrics, while limiting access and retention.
- Run production smoke tests after deployment: sign-in, email, uploads, listing lifecycle, search, inquiry, inspection, moderation, admin denial, payment test, backup restore, and account closure.

## 2. Work you must do or approve yourself

These require real accounts, ownership, money, human judgment, or legal/business decisions. AI can prepare instructions and drafts, but cannot supply the genuine inputs or approve them on your behalf.

- Choose the legal business identity, launch locations, support contact, and people responsible for support and moderation.
- Recruit genuine property owners and agents; obtain their consent, permission to advertise, accurate listing details, photos/videos, and initial supply. Confirm the properties exist and are available.
- Choose the production host/domain or provider address, spending cap, database plan, recovery objectives, and map/email vendors. Create or authorize the accounts and payment method needed for those services.
- Set up and own production Google, Cloudinary, email sender/domain, hosting, database, map provider, and later Paystack accounts. Give AI only scoped access or server-side values; never publish secret keys.
- Name your owner admin account and every person you invite, with their duties and access level. Keep control of account recovery and remove access when someone leaves.
- Approve the public location policy: approximate versus exact home pins, meeting-point visibility, whether live location sharing is offered, and retention.
- Approve free and paid features, final prices, promotions, ranking rules, plan terms, refund decisions, and whether commissions are deferred. A Paystack account is needed only when you enable in-app payment collection.
- Review and approve privacy notice, terms, verification rules, listing standards, paid-placement disclosure, refund policy, and complaint/takedown policy with appropriate professional advice. Assess applicable Nigeria Data Protection Act obligations.
- Approve who may verify agents/properties, what evidence counts, response targets, appeals, and urgent fraud removal.
- Choose financial/accounting arrangements, tax advice, receipt/invoice requirements, settlement account, and who is allowed to approve refunds.
- Check the deployed site yourself as the owner using real devices and accounts; confirm the experience, copy, brand imagery rights, trust signals, and launch criteria.
- Decide when the pilot has enough real inventory and support capacity to open public registration.

## 3. Work to keep doing after deployment and launch

These are operating routines, not one-time code features. The monitoring, backup, support, and moderation **systems** must be ready before opening the public site.

- Review new listings, identity/ownership evidence, duplicates, bad media, reports, appeals, and suspected scams; remove or suspend unsafe content quickly.
- Reconfirm availability, prices, contact responsiveness, and listing quality. Archive rented/sold/stale properties and follow up with inactive agents.
- Answer user and agent support requests; handle account recovery, inspection problems, harassment, payment issues, and complaints within published targets.
- Invite, review, and remove admin staff; check unusual sign-ins and audit logs. Rotate credentials after incidents or staff changes.
- Watch health, uptime, failed requests, email delivery, uploads, map and media usage, queues, and spending; respond to alerts and incidents.
- Check backup jobs and rehearse restores regularly; keep recovery procedures current.
- Reconcile Paystack and bank settlements against NOMA records, review refunds/disputes, export monthly accounts, and work with an accountant when paid features are live.
- Review search-to-contact and listing-to-inquiry conversion, agent response, complaints, and pilot feedback. Improve the product based on observed problems.
- Monitor dependency/security advisories, update packages, deploy fixes, and rerun the release checks.
- Keep policies, help pages, pricing, verification criteria, map-provider terms, and privacy retention practices current as the product changes.
- Acquire new trustworthy supply and users in the chosen areas; expand location coverage only when operations can support it.
- Review map-location sharing and meeting reports for misuse; adjust controls and retention if real-world evidence warrants it.

## Suggested order

1. AI builds the remaining product, admin, maps, and record-keeping systems while you gather genuine listings and make the owner decisions.
2. You provision the production accounts and approve policies/prices. AI deploys and runs smoke tests; you verify the real experience.
3. Invite a small pilot, fix failures, then open to the public only when the [production checklist](production-readiness-checklist.md) has evidence for every applicable launch item.
4. Continue the operating routines in group three after launch.
