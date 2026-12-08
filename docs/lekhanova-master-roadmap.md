# LekhaNova Master Product Roadmap

Status: approved product direction; delivery is incremental. This roadmap does not claim that planned capabilities are already implemented.

## Product goal

Build a general-purpose, India-first accounting and business ERP with a TallyPrime-style workflow, Munim-level billing/GST usability, strong tenant isolation, and a path to Web, Android, iPhone and Windows. LekhaNova must not be hard-coded to OM Traders; each customer business keeps its own legal identity and data.

## Delivery principles

- Preserve existing invoices, vouchers, stock movements, ledgers, payroll and audit history.
- Prefer additive database changes and compatibility adapters; never silently rewrite posted accounting history.
- Enforce tenant isolation, role permissions and auditability in Supabase RLS/RPC, not only in the UI.
- Validate financial calculations with automated tests and reconciliations before release.
- Never put service-role keys, credentials, or private email content in client code, logs, issues or public artifacts.
- Do not enable direct GSTN filing/e-invoice/e-way bill until an authorized provider integration, credentials, test evidence and compliance review are in place.
- A successful static-site build is not a substitute for authenticated browser/device testing against the live database.

## Baseline observed in the repository

The current app already contains Tally-style page navigation and keyboard shortcuts; Party/Product masters; Sales/Purchase multi-item invoice drafts and editing; invoice posting with stock movement and journal triggers; Payment/Receipt and Journal/Contra vouchers; Party Ledger and Day Book; Trial Balance, Profit & Loss and Balance Sheet; GST preparation for GSTR-1/GSTR-3B with CSV exports and a GSTR-2B CSV reconciliation workflow; employee permissions; payroll; and backup UI.

Known scope gaps from the current README and Phase 1 design:
- Stock movement and stock summary exist, but full Godown/Warehouse allocation, transfers and per-godown valuation are not yet established.
- The documented financial reports are Trial Balance, P&L and Balance Sheet; a verified 35+ report catalogue is not yet delivered.
- GST preparation and CSV reconciliation are not the same as direct GST Portal filing. The current importer expects a mapped CSV template rather than the original GST Portal download.
- AI Purchase Bill Scanner is not implemented.
- Backup/restore needs a verified end-to-end restore drill, not just a successful backup action.
- Cross-platform support needs real device and desktop validation. Android packaging exists; iPhone and Windows release paths are not yet proven.
- Company creation/multi-company work has open, stacked pull requests and must be reconciled before enabling company switching in production.
- Live Supabase schema and migration history must be checked before any new production accounting migration.

## Priority roadmap

### 1. TallyPrime-style Gateway and keyboard workflow
- Keep the centered, compact Gateway/menu and page-by-page navigation.
- Maintain consistent shortcuts and Go To search, with no shortcut interception while users type.
- Add contextual shortcut help and focus the first relevant field when opening a transaction.
- Acceptance: desktop and mobile navigation tests; keyboard sequence tests; browser Back/Forward tests; permission-aware navigation.

### 2. Fast Sales/Purchase billing and editing
- Preserve one familiar entry layout for create, reopen, edit and print.
- Improve line-item keyboard navigation, product/party quick-create, duplicate protection, validation and save feedback.
- Make draft vs posted status explicit; posted corrections must use controlled, auditable correction flows.
- Acceptance: save/reload/edit tests for both Sales and Purchase; GST rounding tests; duplicate invoice tests; stock/journal reconciliation; owner and employee permission tests.

### 3. Live Stock and Godown Management
- Retain current stock ledger and movement history.
- Add Godown/Warehouse masters, opening stock by location, stock transfer vouchers, per-godown stock balance and valuation.
- Define behavior for negative stock, batch/expiry and unit conversions before implementation.
- Acceptance: purchase/sale/transfer/adjustment tests; cross-godown conservation; per-location valuation; permission and audit tests.

### 4. Complete financial statements and 35+ reports
- First certify Trial Balance, P&L and Balance Sheet against posted journals and opening balances.
- Add a report catalogue with clear definitions, date filters, drill-down to source vouchers, export and print.
- Planned report families: books/registers, ledger/group summaries, receivables/payables, inventory, GST, cash/bank, profitability and statutory summaries.
- Do not advertise a report count until each report exists, reconciles and has tests.
- Acceptance: trial balance balances; balance sheet equation reconciles; P&L matches ledger balances; drill-down totals match source entries.

### 5. GST Return and reconciliation
- Strengthen GSTR-1, GSTR-3B and GSTR-2B workflows, including amendments, credit/debit notes, place of supply, reverse charge and ITC eligibility review.
- Import official portal files through a documented mapping flow; preserve source files and reconciliation decisions.
- Keep portal filing as a separate authorized integration milestone.
- Acceptance: test fixtures for B2B/B2C, interstate/intrastate, nil/exempt, reverse charge, notes, amendments and rounding; reconciliation exceptions are visible; exports validated against current GSTN schema before any filing integration.

### 6. AI Purchase Bill Scanner
- Extract supplier, GSTIN, invoice number/date, HSN, quantities, rates, discounts and taxes from images/PDFs.
- Present confidence and source evidence per field; require user review before saving a draft.
- Never auto-post a scanned document without explicit user confirmation.
- Acceptance: benchmark with varied real-world bills; field-level accuracy report; duplicate detection; human correction audit trail; privacy and retention controls.

### 7. Backup, permissions and audit trail
- Verify encrypted/private backup, restore ordering, integrity checks and recovery procedure.
- Add least-privilege role templates and permission tests for every business module.
- Record who created, edited, posted, corrected, cancelled, exported and restored records.
- Make posted financial history traceable and correctable only through controlled reversals/corrections.
- Acceptance: restore drill into a disposable environment; tenant-isolation tests; employee permission matrix; audit completeness checks.

### 8. Web, Android, iPhone and Windows
- Keep a shared responsive web application and a documented platform shell/release process.
- Validate Android APK/AAB on physical devices; define iOS packaging/signing and Windows desktop packaging separately.
- Document online/offline behavior honestly; do not imply offline accounting sync until conflict handling is implemented.
- Acceptance: install, login, navigation, invoice, print/share, update and recovery tests on each supported platform.

## Immediate execution order

1. Reconcile the open stacked Gateway/company-management and Android live-update pull requests; do not enable multi-company switching until their migrations and tenant-scoped queries pass a disposable-database test.
2. Run a read-only Supabase schema, migration, RLS and RPC preflight. No production schema mutation during this audit.
3. Build a test matrix for invoice save/reload/edit, stock posting, voucher balancing, Trial Balance, P&L, Balance Sheet and permissions.
4. Close the accounting correctness gaps before expanding report count or adding Godown and AI scanning.
5. Ship each bounded change through a reviewed pull request and verify the relevant GitHub Actions plus an authenticated live test.

## Release gate

A feature is complete only when its implementation, migration status (if any), automated validation, permission coverage, user-visible behavior and deployment/device verification are recorded. Any unverified item must remain marked as pending.
