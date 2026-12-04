# NOMA launch readiness audit — 4 December 2026

## Verdict

The local product is a credible private-pilot foundation. It is not ready for unrestricted public registration. The main blockers are trusted live inventory, production operations, external-provider verification, and unresolved security advisories. A polished interface cannot compensate for an empty marketplace or unavailable account email.

## Evidence and limits

- Frontend production build, TypeScript, and formatting pass. Seven Rust unit tests and all 13 Playwright scenarios pass against an isolated PostgreSQL test database. The suite exercises browser registration, publishing, search, favorites, inquiries, reviews, moderation, account closure, billing webhook settlement, authorization, and mobile home/search.
- The public local catalog observed during the UI review was empty. The homepage displays explicitly labelled illustrative cards. Those are not real, available properties.
- The integration suite simulates Paystack webhook delivery and does not prove a real checkout. It does not complete live Google sign-in, real Resend delivery to another person, or a production Cloudinary upload. A previous validation record reports a successful live Cloudinary upload, but the current release still needs its own production smoke test.
- `npm audit` now reports zero vulnerabilities. The Rust dependency refresh reduced `cargo audit` findings from 26 to four. The remaining findings are `cookie` RUSTSEC-2026-0594, `h2` RUSTSEC-2026-0258, `libsqlite3-sys` RUSTSEC-2026-0459, and `rsa` RUSTSEC-2023-0071. The latter two have no dependency path in the current build, but remain in the lockfile. The `cookie` advisory concerns forked processes; assess whether that condition exists in deployment. Assess whether HTTP/2 request bodies can reach Actix before accepting the `h2` risk. Do not silently dismiss these warnings.
- The browser review covered public home, Discover, and login screens, plus automated mobile home/search. It was not a manual pass across every role, viewport, screen reader, provider, or production environment.

## Before a small invite-only pilot

1. Publish a limited set of real, consented, currently available properties with clear photos, prices, locations, and reachable agents. Remove or keep clearly labelled all illustration. Reconfirm availability and duplicates manually.
2. Deploy a private HTTPS environment with a managed PostgreSQL database. Set private environment values, exact allowed origins, secure cookies, and a dedicated admin account. Run the production preflight and smoke list in [launch-runbook.md](launch-runbook.md).
3. Prove Google sign-in on the deployed origin. With Resend's development sender, restrict email registration to accounts that can actually receive messages; a Google-only pilot is possible if email delivery is not ready.
4. Test one genuine signed photo upload, video upload or YouTube embed, public listing, inquiry, inspection request, review, report, suspension, and account deletion using disposable accounts on the deployed site. Test both desktop and narrow phones.
5. Resolve or document the four remaining Rust advisories with a deployment-specific exposure assessment. Keep dependency scanning in CI.
6. Name an owner for listing review, fraud reports, verification evidence, inbox response, and account problems. Provide a visible support route and response target.

## Before unrestricted public users

1. Move off free-tier infrastructure to a service and database with reliable uptime, backups and recovery. Restore a backup into a separate database and record recovery time. Add retained logs, alerts, error tracking, and a clear rollback procedure.
2. Verify an email sending domain or replace the email provider with one that can deliver transactional mail to arbitrary users. Confirm registration, verification, reset, notifications, bounce handling, and abuse limits in production.
3. Publish reviewed privacy, terms, acceptable-listing and verification policies, business identity, contact details, and a complaint/takedown process. Make the distinction between verified agent, verified property, and paid placement unmistakable.
4. Decide whether paid featured placements and agent plans are in launch scope. If yes, approve final prices, disclosure, refund/support handling, reconcile real Paystack test transactions end to end, and then authorize live mode. Keep payments disabled until these are complete. Check Paystack's current webhook-signature migration before live use; NOMA currently validates `X-Paystack-Signature`, which Paystack now marks deprecated in its [webhook documentation](https://paystack.com/docs/v2/developer-tools/integration/webhooks).
5. Establish a repeatable supply and quality process: agent onboarding, permission to advertise, duplicate checks, image rights, moderation turnaround, stale-listing expiry, price corrections, availability confirmation, and dispute escalation.
6. Finish accessibility and device testing across all roles and core flows, including keyboard operation, focus order, labels, color contrast, image alternatives, slow networks, and common Android/iPhone sizes. The existing browser tests focus on home/search, not every page.
7. Add a measurable acquisition and reliability funnel with a privacy-aware retention policy: visits, searches, listing views, contact attempts, published listings, failed uploads, abandoned forms, delivery failures, and moderation queue age. The admin page has operational counts but no user journey analytics.
8. Add a property map to Discover and property details: search within the visible map, show property pins and useful nearby landmarks, and offer directions. A user's "near me" location must be optional. Public pins should be approximate where publishing an exact home address would expose occupants; reveal precise meeting instructions only to the people involved in a confirmed inspection.
9. Create a durable commercial record for each paid product and each lead or inspection. Record who paid, what they bought, the price and currency at purchase time, provider reference, confirmation, entitlement dates, refund or reversal, and an append-only event history. Reconcile provider settlements against NOMA records and export monthly accounts. Give inquiries and inspections a clear status history without trying to read private WhatsApp conversations.

## Product and experience improvements after the pilot gate

- Show full rental move-in costs, recurring period, fees and deposit separately from the asking price. Distinguish short-let nightly totals from annual rent.
- Add saved searches and new-listing alerts if users actually return to monitor inventory. Make location coverage and no-results suggestions more useful as the catalog grows.
- Add per-listing page metadata, social preview images, structured property data, a sitemap and robots policy before investing in search acquisition.
- Consider map search, neighbourhood guides, market trends and more sophisticated rankings only after there is enough trusted inventory and engagement to justify them.
- Keep the admin experience role protected. A separate domain/site is optional for product architecture; isolation and access control are the required properties.
- A meeting-location feature can follow the property map: confirmed inspection time and meeting point, navigation for both parties, and optional time-limited location sharing started by each participant. Never place buyers' or agents' live locations on a public map; stop sharing automatically when the appointment ends.
- A map can start with [MapLibre](https://maplibre.org/maplibre-gl-js/docs/) and [OpenStreetMap data](https://www.openstreetmap.org/copyright), with attribution. Choose a tile provider and budget before public traffic: OpenStreetMap's volunteer tile service has [usage limits and no uptime guarantee](https://operations.osmfoundation.org/policies/tiles/).

## Revenue recommendation

Start with free standard listings to build trustworthy supply. The first paid products should be clearly labelled featured placements and an agent plan with concrete benefits, such as more active listings and better management tools. Nigeria Property Centre's published visibility ladder is an example of transparent free and paid placement; NOMA should define its own ranking rules and never sell a verification badge. Existing NOMA billing tables and Paystack flows support agent plans and featured listings, but their seeded prices are provisional and live payment reconciliation/refund operations are not complete.

Treat a commission on a completed rental or sale as a later business model. When contact moves to WhatsApp or a bank transfer, NOMA cannot reliably prove that the transaction completed or collect a commission. A commission would require an agreed fee, a tracked transaction or booking, confirmation from the parties, dispute handling, and a collection mechanism. Do not claim revenue from clicks, inquiries, or unverified off-platform deals.

For financial records, keep immutable purchase and payment events alongside a current status, store the product price at purchase time, issue a receipt, record refunds and reversals as new events, and reconcile daily with Paystack. Keep a separate lead/inspection timeline for service quality and conversion reporting. Restrict access to personal and financial records by role and define retention before launch.

## Competitor comparison

| Platform | Current visible strength | NOMA implication |
| --- | --- | --- |
| [Nigeria Property Centre](https://nigeriapropertycentre.com/frequently-asked-questions) | Extensive filters, favorites, direct WhatsApp/call contact, reporting, agent verification, and alerts. Its [ranking tiers](https://nigeriapropertycentre.com/types-of-listings) explain free versus paid visibility. | Prioritize trust, current inventory, clear placement labels, and useful saved search before advanced marketplace features. |
| [PropertyPro](https://propertypro.ng/property-for-rent/agent-list) | Large searchable inventory and direct phone/WhatsApp contact. | NOMA's direct contact model is viable; density and freshness of listings are the differentiators to prove. |
| [Private Property](https://privateproperty.ng/market-trends/sale/lagos) | Area-level asking-price trends and market context. | Market data can follow once NOMA has enough representative listings. |
| [BuyLetLive](https://buyletlive.com/) | Curated/verified properties, advisory and managed short lets. | Verification operations must be credible, not merely a badge in the interface. |
| [Spleet](https://spleet.africa/) | Vetted rentals and flexible payment products. | Financing or rent-payment products are separate, later business lines and are not needed for the first NOMA pilot. |

## Codebase notes

- The modular Rust API and relational model have clear domain boundaries and role checks. React pages and shared components are organized by feature. Avoid splitting into microservices for launch.
- Some UI files are large (`styles.css`, the listing form, dashboard, and admin page). Refactor when making related changes; size alone does not block release.
- Search pagination had a mismatch: Discover defaulted to featured order for the first page but not later pages. This audit corrected that, along with Discover's all-property copy and the empty catalog message.
- The API limiter is process local. Production edge limits must work across replicas. Migrations run at API startup, so follow the one-instance rollout in the runbook.
