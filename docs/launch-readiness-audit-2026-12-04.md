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
4. Decide whether paid featured placements and agent plans are in launch scope. If yes, approve final prices, disclosure, refund/support handling, reconcile real Paystack test transactions end to end, and then authorize live mode. Keep payments disabled until these are complete.
5. Establish a repeatable supply and quality process: agent onboarding, permission to advertise, duplicate checks, image rights, moderation turnaround, stale-listing expiry, price corrections, availability confirmation, and dispute escalation.
6. Finish accessibility and device testing across all roles and core flows, including keyboard operation, focus order, labels, color contrast, image alternatives, slow networks, and common Android/iPhone sizes. The existing browser tests focus on home/search, not every page.
7. Add a measurable acquisition and reliability funnel with a privacy-aware retention policy: visits, searches, listing views, contact attempts, published listings, failed uploads, abandoned forms, delivery failures, and moderation queue age. The admin page has operational counts but no user journey analytics.

## Product and experience improvements after the pilot gate

- Show full rental move-in costs, recurring period, fees and deposit separately from the asking price. Distinguish short-let nightly totals from annual rent.
- Add saved searches and new-listing alerts if users actually return to monitor inventory. Make location coverage and no-results suggestions more useful as the catalog grows.
- Add per-listing page metadata, social preview images, structured property data, a sitemap and robots policy before investing in search acquisition.
- Consider map search, neighbourhood guides, market trends and more sophisticated rankings only after there is enough trusted inventory and engagement to justify them.
- Keep the admin experience role protected. A separate domain/site is optional for product architecture; isolation and access control are the required properties.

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
