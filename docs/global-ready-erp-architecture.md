# OM TRADERS Global ERP — Target Architecture

**Status:** Proposed architecture; not a production implementation  
**Product decision:** India-first launch, global-ready foundations, shared Web + Android + iPhone + Desktop experience  
**Related issue:** #12

## 1. Product direction

OM TRADERS will evolve incrementally from the existing India-oriented accounting application into a multi-tenant, multi-company ERP platform. India remains the first supported market. The architecture must make future country expansion possible without pretending that tax or statutory compliance is already implemented for those countries.

The existing application, database records, accounting behavior, and current users are compatibility constraints. No big-bang rewrite is planned.

### Product principles

1. **Accounting correctness before feature breadth.** Posted financial records must remain balanced, traceable, and auditable.
2. **Tenant isolation by default.** Every business-owned record is scoped and authorized on the server/database, not merely hidden in the UI.
3. **Historical immutability.** Changes to tax rules, exchange rates, company settings, or account mappings must not silently recalculate already-posted documents.
4. **Country packs, not scattered conditionals.** Country-specific tax and statutory behavior is versioned, testable, and independently reviewed.
5. **One domain, multiple clients.** Web, Android, iOS, and Desktop clients share business rules and backend contracts.
6. **Incremental migration.** Existing India-based workflows continue while new capabilities are introduced behind tested boundaries.

## 2. Current-state baseline

The current repository describes a responsive HTML/CSS/JavaScript application using Supabase. It currently includes owner/employee sign-in, a business profile and dashboard, parties and products, Sales/Purchase invoices, GST calculations, stock movements, Payment/Receipt, Day Book, Trial Balance, Profit & Loss, Balance Sheet, and GST return preparation exports.

Current limitations that matter to this architecture:

- The current UI and data model are India-oriented; complete country, legal-entity, locale, and multi-currency configuration is not present.
- Employee permissions and Supabase RLS are part of the current authorization model and must be preserved and strengthened.
- GST CSV outputs are preparation aids, not GSTN filing payloads or direct portal submission.
- The current browser app accesses Supabase from the client. A stable versioned application API boundary is a target-state requirement before adding several client types.
- Repository source checks do not prove live database migration state or signed-in production behavior.

## 3. Target logical architecture

```mermaid
flowchart TB
  subgraph Clients
    WEB[Web / PWA]
    AND[Android]
    IOS[iPhone / iOS]
    DESK[Desktop]
  end

  WEB --> API[Versioned Application API]
  AND --> API
  IOS --> API
  DESK --> API

  API --> AUTH[Identity and Authorization]
  API --> CORE[ERP Domain Services]
  CORE --> ACC[Accounting]
  CORE --> INV[Inventory and Orders]
  CORE --> TAX[Tax and Compliance Packs]
  CORE --> CRM[Parties and CRM]
  CORE --> REP[Reporting and Analytics]
  CORE --> LOC[Localization and Currency]
  CORE --> DB[(Tenant-scoped PostgreSQL)]
  CORE --> AUD[Audit and Event History]
  CORE --> FILES[Private Document Storage]
  CORE --> JOBS[Background Jobs and Integrations]
  JOBS --> EXT[Approved Banking / Tax / Payment Providers]
```

This is a logical target, not a claim that these services already exist. The first implementation should remain a modular application backed by the current Supabase/PostgreSQL environment where practical. Split services only when operational scale or isolation requirements justify it.

### Domain boundaries

- **Identity & tenancy:** users, memberships, roles, permissions, tenant context, sessions.
- **Organization:** business, legal entity, branch, address, registration identifiers, fiscal calendar.
- **Accounting:** chart of accounts, vouchers, journal posting, periods, dimensions, consolidation.
- **Sales & procurement:** quotations, orders, invoices, credit/debit notes, receipts, payments.
- **Inventory:** items, units, warehouses, batches, valuation, stock movements.
- **Tax & compliance:** country tax profiles, registrations, tax codes, return preparation, provider adapters.
- **Localization:** language, locale, timezone, date/number formats, currencies.
- **Reporting:** ledgers, Trial Balance, P&L, Balance Sheet, management reports.
- **Platform:** files, notifications, audit, backups, observability, integrations.

## 4. Organization, tenant, and legal-entity model

Keep the existing owner/business relationship working during migration. Introduce explicit organization concepts through additive migrations and compatibility views/adapters rather than renaming or repurposing existing identifiers in place.

Proposed conceptual entities:

| Entity | Responsibility |
|---|---|
| `tenants` | Customer/workspace security boundary and subscription ownership |
| `businesses` | Existing business workspace compatibility boundary |
| `legal_entities` | Registered company or legal person with its own books and registrations |
| `branches` | Operational locations belonging to a legal entity |
| `business_members` | Existing user membership and role/permission bridge |
| `fiscal_periods` | Open, soft-closed, and locked accounting periods |
| `country_profiles` | Country, jurisdiction, regulatory configuration version |
| `tax_registrations` | GST/VAT/sales-tax registrations scoped to a legal entity |
| `audit_events` | Append-only record of sensitive business actions |

Initial compatibility mapping: one existing OM TRADERS business maps to one tenant and one default legal entity. This is a migration target, not a statement that these rows already exist.

Every new business-owned row must carry a stable tenant/business scope and, where accounting ownership matters, a legal-entity scope. Database constraints and RLS policies must prevent cross-tenant access even if a client sends a forged identifier.

## 5. Global-ready money and accounting rules

### Currency model

Support distinct:
- **Functional/base currency:** the currency in which a legal entity maintains its books.
- **Transaction currency:** the currency agreed for an invoice, order, receipt, or payment.
- **Presentation/reporting currency:** the currency used to display consolidated or management reports.

Proposed currency configuration includes ISO 4217 code, display precision, rounding mode, and effective dates. Store monetary values using PostgreSQL `numeric` with explicit precision/scale; do not use JavaScript binary floating-point as the authoritative accounting calculation.

For foreign-currency documents, persist an immutable posting snapshot containing:
- original transaction-currency amount;
- functional-currency amount;
- exchange-rate value and direction;
- rate source/reference and effective timestamp/date;
- rounding policy/version;
- realized exchange difference where applicable.

Never silently replace the rate on a posted document when a later market rate is imported. Revaluation and realized/unrealized FX adjustments must be explicit accounting events with audit history.

### Accounting periods and ledgers

- Every posted voucher belongs to a legal entity and accounting period.
- Prevent posting into locked periods except through a controlled, authorized adjustment workflow.
- Preserve debit/credit balance invariants and unique voucher numbering within the appropriate entity/type/period scope.
- Support account mappings and dimensions without changing the meaning of existing account codes.
- Consolidation and inter-company eliminations are later phases; they must not be simulated by combining unrelated ledgers.

## 6. Country and tax packs

India is the first country pack. Country packs should expose a stable contract for:
- tax identifiers and registrations;
- tax codes/rates and effective dates;
- place-of-supply and tax jurisdiction decisions;
- invoice numbering and mandatory fields;
- tax rounding and exemption/reverse-charge handling;
- return schemas and export formats;
- integration adapter requirements.

A tax pack must be versioned. Each posted document stores the country-pack/rule version and the computed tax breakdown used at posting time. Rule updates apply to new documents only unless an explicit correction/reversal is recorded.

No additional country should be labelled supported or compliant until its official requirements, test cases, filing formats, and qualified local review are complete. Direct electronic filing must use an authorized provider/API where required.

## 7. Localization

Each user may select a display language and locale. Each legal entity has its own country, timezone, fiscal calendar, and functional currency. Store timestamps in UTC and render them in the entity/user timezone according to the business event. Store dates as date values where they represent accounting dates rather than instants.

Locale controls presentation (language, date, decimal/group separators); it must never change stored numeric values or tax calculations. Translation keys should be externalized from UI components.

## 8. Client strategy: Web + Android + iPhone + Desktop

### Recommended sequence

1. **Web first:** retain and stabilize the current web application; make it responsive and installable as a PWA where supported.
2. **Shared API and domain contracts:** move critical business operations behind versioned, server-authorized endpoints/RPCs. The browser must not be the sole source of business rules.
3. **Mobile:** evaluate a shared cross-platform client shell (for example, a web-based hybrid wrapper) after API contracts and offline/security needs are clear. Android and iOS release requirements, secure token storage, deep links, camera/file workflows, and app-store policies must be tested.
4. **Desktop:** initially support the web/PWA experience. Evaluate a desktop wrapper only when printing, local file workflows, device integration, or offline needs justify it.
5. **Shared quality gates:** maintain one API contract and domain test suite across all clients; client-specific UI may differ.

Do not select or migrate to a new frontend framework solely for branding. First inventory existing code, testability, hosting, user device requirements, and the cost of packaging/updating each client.

## 9. Security, privacy, and operations

- Enforce tenant and legal-entity scope in database policies and server-side authorization.
- Use least-privilege roles and granular permissions; employee UI visibility is not a security boundary.
- Keep privileged keys and provider secrets server-side only.
- Require audit events for posting, reversal, permission changes, tax configuration changes, exports, and backup/restore.
- Use private object storage and short-lived signed access for invoices and attachments.
- Encrypt transport; define encryption-at-rest, retention, deletion, and recovery policies.
- Backups must be encrypted, scheduled, isolated from production credentials, and periodically restore-tested.
- Add structured logs, error monitoring, job retry/dead-letter handling, uptime checks, and operational alerts.
- Establish data-residency and cross-border transfer requirements before onboarding customers in another jurisdiction.

## 10. Integration boundaries

Create provider adapters rather than coupling accounting logic directly to a single vendor:
- tax/GST/VAT filing and e-invoicing;
- payment gateways and bank feeds;
- exchange-rate providers;
- email/SMS/WhatsApp notifications;
- shipping and e-commerce platforms.

Each integration needs explicit authorization, scoped credentials, idempotency keys, webhook signature verification, retry policy, audit logs, and a manual fallback. Never store provider secrets in browser code or expose private user mailbox contents to external services.

## 11. Staged implementation plan

### Stage 0 — Architecture and risk baseline
- Record current schema, RLS, RPC, posting, and report dependencies.
- Approve domain boundaries, compatibility mapping, and API strategy.
- Define test fixtures and baseline signed-in smoke tests.
- Keep the existing India workflow unchanged.

### Stage 1 — India accounting reliability
- Finish manual voucher/report integration and validate reports.
- Add safe voucher reversal/cancellation with immutable audit history.
- Verify stock, invoice posting, COGS, ledger, Trial Balance, P&L, and Balance Sheet.
- Validate backup/restore and employee permission boundaries.
- Confirm all required Supabase migrations on a backed-up test environment before production.

### Stage 2 — Organization and localization foundations
- Add tenant/legal-entity/branch mapping additively.
- Add locale, timezone, country profile, functional currency, and fiscal-period configuration.
- Migrate existing businesses to India defaults with reversible scripts.
- Add authorization and isolation tests for every new table/RPC.

### Stage 3 — Multi-currency and API boundary
- Add exchange-rate tables and immutable transaction-currency snapshots.
- Add versioned API contracts for core workflows.
- Add idempotency, audit, API authorization, and integration test coverage.

### Stage 4 — Multi-client delivery
- Harden Web/PWA.
- Build Android and iOS clients against the same API.
- Deliver Desktop packaging only after confirming required native capabilities.
- Add mobile/device security, accessibility, offline conflict rules, and release automation.

### Stage 5 — Additional country packs
- Select one target country based on customer demand.
- Complete official regulatory research and local expert review.
- Implement tax/invoice/return rules with effective-dated tests.
- Run parallel validation before enabling production filing or statutory claims.

### Stage 6 — Enterprise capabilities
- Multi-entity consolidation, inter-company accounting, advanced inventory/manufacturing, payroll, workflow approvals, analytics, and subscription/tenant administration.

## 12. First engineering slices

The first code changes should be narrow and independently testable:

1. Add architecture documentation and a current-state schema/RLS inventory.
2. Add automated regression checks for existing India workflows and database authorization.
3. Define an additive organization/country/locale configuration migration only after the inventory confirms safe keys and relationships.
4. Introduce a single tenant-context resolver used by all new API operations.
5. Add currency primitives and calculation tests before enabling foreign-currency posting.

Do not add unused columns or speculative country tax tables before the domain contract is reviewed. Do not apply migrations to the live Supabase project as part of the architecture-documentation step.

## 13. Definition of production readiness

A release is not production-ready merely because GitHub Pages loads. Require:
- clean migration on a production-like database and verified rollback/restore plan;
- signed-in owner and employee browser tests;
- tenant-isolation/RLS tests, including forged IDs and unauthorized RPC calls;
- accounting invariant tests and reconciled sample reports;
- backup restore drill;
- performance/load and security review appropriate to expected volume;
- monitored deployment and documented incident/recovery procedures;
- country-specific legal/tax review before any compliance claim.

## 14. Open decisions

These require evidence before implementation choices are locked:
- expected initial customer count and peak concurrent users;
- whether each tenant can own multiple independent legal entities from the first schema release;
- offline requirements for mobile/desktop and conflict-resolution behavior;
- data-residency requirements for future markets;
- desktop-native printing/device integration requirements;
- selected exchange-rate and tax-provider integrations;
- subscription/billing and SaaS onboarding model.

## 15. Explicit current status

This document defines a proposed target architecture. It does not implement multi-country tax, multi-currency posting, native mobile/desktop applications, production database changes, or legal compliance. Those capabilities will be delivered and validated in separate, reviewable stages.
