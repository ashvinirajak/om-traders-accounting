# Quicko GSP onboarding — OM TRADERS

## Decision

Quicko is the selected GSP candidate for the OM TRADERS GST integration. This repository change is only a secure backend scaffold. It does **not** connect to GSTN, authenticate a taxpayer, fetch returns, or file a return.

## Provider onboarding

1. Contact Quicko at [gsp@quicko.com](mailto:gsp@quicko.com) and request ASP onboarding for an accounting / GST filing software integration.
2. Provide the software name (OM TRADERS Online Accounting), business/company details and registered GSTIN directly to Quicko through its approved channel, estimated monthly API volume, and a technical contact.
3. Obtain and review Quicko's ASP agreement, current API documentation, sandbox base URL, authentication scheme, permitted APIs, rate limits, pricing, support process and production approval requirements.
4. Ask Quicko to confirm the exact GST Portal GSP/ASP consent steps for the taxpayer. Do not share GST Portal password or OTP with the software developer.
5. Test taxpayer consent/authentication and read-only GST data in sandbox first. Add return preparation and filing only after provider approval and explicit taxpayer confirmation.

## Backend deployment

Deploy `workers/quicko-gsp/worker.js` as a Cloudflare Worker. Configure:

- `ALLOWED_ORIGINS`: exact OM TRADERS website origin(s), comma-separated.
- Quicko credentials and base URL: configure only after Quicko issues the approved credentials and confirms the exact names/authentication model. The current Worker uses placeholder names only for a readiness check; no Quicko request is made.

Never put provider secrets in `index.html`, `app.js`, `config.js`, GitHub Pages, or browser storage. Store them as Cloudflare Worker secrets/variables. Use separate sandbox and production credentials.

## Current Worker routes

- `GET /health`: worker health only.
- `GET /api/gsp/status`: reports that Quicko is selected and whether placeholder configuration values exist; it does not claim a live connection.
- `/api/gsp/*`: deliberately returns `503 GSP_API_NOT_CONFIGURED` until the approved Quicko API contract is implemented.

## Implementation gates

- [ ] Quicko confirms ASP onboarding and signs required agreement.
- [ ] Receive current API documentation and sandbox credentials.
- [ ] Confirm GST Portal consent flow and taxpayer authorization.
- [ ] Implement provider-specific authentication and API endpoints server-side.
- [ ] Add request validation, audit logs, rate limiting, idempotency and safe error handling.
- [ ] Test GSTR-1, GSTR-3B, GSTR-2B and filing-status flows in sandbox.
- [ ] Obtain production approval; configure production secrets.
- [ ] Require explicit taxpayer review and confirmation before any filing action.

## Suggested onboarding email

**To:** gsp@quicko.com  
**Subject:** ASP onboarding request — OM TRADERS Online Accounting

Hello Quicko GSP Team,

We are developing OM TRADERS Online Accounting, a browser-based accounting and GST return preparation application. We would like to onboard as an ASP using Quicko GSP APIs.

Please share your ASP onboarding process, required documents and agreement, API documentation, sandbox access, authentication method, pricing, expected API limits, and production enablement requirements.

Our intended use cases are taxpayer-authorized GST data access, GSTR-1 and GSTR-3B preparation/filing workflows, GSTR-2B retrieval and reconciliation, and filing-status tracking. All taxpayer actions will be performed only with the required authorization and confirmation.

Please let us know the information you need from us to begin the review.

Regards,  
OM TRADERS Online Accounting Team
