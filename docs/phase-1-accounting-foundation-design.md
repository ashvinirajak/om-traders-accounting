# OM TRADERS — Phase 1 accounting foundation design

Status: design proposal only. This document does not change the live Supabase database or application behavior.

## 1. Scope and acceptance criteria

Phase 1 establishes a dependable accounting core before adding more screens. It covers:

- A hierarchical chart of accounts (groups and ledgers), opening balances, active/inactive state and account codes.
- Voucher types: Journal, Contra, Payment, Receipt, Sales, Purchase, Debit Note and Credit Note.
- Voucher dates, numbering series, party/reference/narration, bill-wise allocation and optional cost-centre dimensions.
- A posting engine that creates balanced, immutable journal entries and rejects unbalanced or invalid vouchers.
- Reversal/cancellation by a linked reversal entry; no silent deletion or rewriting of posted financial history.
- Read-only voucher register, cash/bank book and audit trail foundations.
- Existing Sales/Purchase invoice and Payment/Receipt workflows remain compatible during migration.

Acceptance requires automated tests for balancing, permissions, duplicate numbers, posting idempotency, reversal, opening balances and legacy reconciliation. A real authenticated owner + employee browser test is required before release.

## 2. Current repository facts and important gaps

The current frontend already has page navigation, owner/employee login, Party/Product masters, Sales/Purchase invoice drafts, Payment/Receipt transactions, Party Ledger, Day Book, Trial Balance, P&L, Balance Sheet and GST preparation.

The checked-in double-entry migration defines:

- `accounts(id, owner_id, account_code, account_name, account_type, created_at)`, unique by owner and account code.
- `journal_entries(id, owner_id, entry_date, narration, source_type, source_id, created_at)`, unique by owner/source type/source id. Its current source_type check allows only invoice, transaction and opening.
- `journal_entry_lines(id, owner_id, journal_entry_id, account_id, debit, credit, memo)`; each line must have exactly one positive side.
- Existing account types are asset, liability, equity, income and expense.
- The current chart seeder creates Cash, Bank, Accounts Receivable, Inventory, Input GST, Accounts Payable, Output GST, Owner Capital, Sales, COGS, Operating Expenses and Other Income.

The checked-in invoice posting migration shows owner_id-based stock movement records and stock posting. Employee permission migrations add a business permission helper and specific RLS policies. Existing RPCs and triggers post invoices and transactions into the current journal model.

Important unresolved items before production migration:

1. The original/base table-creation migrations for parties, products, invoices, invoice_items, transactions, businesses and business_members were not found among the README-listed migration files inspected in this pass. The live Supabase schema and deployed migration history are not accessible from this GitHub-only workflow.
2. Therefore, exact foreign keys, unique constraints, triggers, RLS policies and whether every table has the expected owner_id cannot yet be certified.
3. Current journal source_type constraints and existing report/RPC behavior must be tested against the actual live schema before changing them.
4. The current app's invoice and transaction forms are separate. A unified voucher experience needs a compatibility/bridge plan, not a risky rewrite of existing records.

No database migration should be run until these facts are confirmed against Supabase.

## 3. Proposed accounting model

### 3.1 Chart of accounts

Extend the existing `accounts` table additively rather than replacing it:

- `parent_account_id uuid null` — parent group/ledger hierarchy, self-reference constrained to the same owner.
- `is_group boolean not null default false` — group nodes are non-postable; ledger nodes are postable.
- `is_active boolean not null default true`.
- `opening_debit numeric(14,2) not null default 0`.
- `opening_credit numeric(14,2) not null default 0`.
- Optional `notes text` and `updated_at timestamptz`.

Keep `account_type` for compatibility. Add validation so opening debit and credit cannot both be positive; validate that parent and child belong to the same owner and group nodes cannot receive journal lines. Avoid changing existing account codes or names automatically.

Suggested default groups (business can customize): Capital, Current Assets, Fixed Assets, Current Liabilities, Loans, Sales Accounts, Direct Expenses, Indirect Expenses, Direct Income and Indirect Income. Existing seeded ledgers remain available and are mapped under suitable groups only after owner review.

### 3.2 Voucher header and lines

Introduce a new canonical `vouchers` header for new voucher workflows, while preserving legacy `invoices` and `transactions` during transition.

Header fields:
- id, owner_id, voucher_type, voucher_number, voucher_date, status (draft/posted/cancelled), narration.
- party_id nullable, reference_number nullable, reference_date nullable.
- numbering_series_id nullable, source_legacy_type/source_legacy_id nullable for one-to-one migration traceability.
- created_by, posted_by, posted_at, cancelled_by, cancelled_at, reversal_voucher_id nullable, created_at, updated_at.

Voucher lines:
- id, owner_id, voucher_id, line_no, account_id, party_id nullable, description.
- debit and credit numeric(14,2), exactly one positive per line.
- optional cost_centre_id and reference/allocation metadata.
- For inventory-linked lines, a later inventory bridge can add product_id, quantity and unit_rate; do not mix stock quantity semantics into the base accounting line prematurely.

Unique constraint: (owner_id, voucher_type, voucher_number). Add indexes by owner/date, owner/type/date, party/date and voucher-line account. Use UUID foreign keys and same-owner integrity checks (composite owner/id references or guarded triggers/RPC validation).

### 3.3 Voucher types and posting rules

| Voucher | Debit | Credit |
|---|---|---|
| Journal | Account(s) debited | Account(s) credited |
| Contra | Cash/Bank received | Cash/Bank paid/transferred |
| Payment | Expense, supplier, asset or other debit | Cash/Bank |
| Receipt | Cash/Bank | Customer, income or other credit |
| Sales | Customer/Cash/Bank | Sales + Output GST |
| Purchase | Purchase/Inventory + Input GST | Supplier/Cash/Bank |
| Debit Note | Depends on purchase/sales return context | Counter-account + tax adjustment |
| Credit Note | Depends on sales/purchase return context | Counter-account + tax adjustment |

These are accounting templates, not unconditional hard-coded entries. Voucher validation must require total debits = total credits within ₹0.01, at least two valid ledger lines, active postable accounts, same-owner references, valid date/number and type-specific required fields. GST and inventory lines are generated only from validated tax/inventory detail and approved business rules.

### 3.4 Posting lifecycle

1. Draft can be edited and validated.
2. Post runs inside one database transaction under a permission-checked RPC.
3. RPC locks the voucher, validates ownership/permissions/number uniqueness and balanced totals, then writes journal entry + journal lines and marks voucher posted.
4. A unique source link prevents duplicate journal creation on retries.
5. Posted voucher content is immutable. Corrections use a reversal voucher plus a replacement voucher; cancellation is allowed only with a traceable reversal where accounting impact exists.
6. Every state change records actor, timestamp, action and reason in an audit log.

Existing invoice/transaction posting triggers must be retained until reconciliation proves that the new engine produces equivalent journals. Do not double-post legacy records.

## 4. Migration sequence (proposal; not yet executable)

1. **Preflight only:** obtain a schema-only dump or inspect Supabase Table Editor/SQL catalog for all existing table definitions, indexes, constraints, triggers, policies and applied migration history. No business rows are needed.
2. Add account hierarchy/opening fields and same-owner validation helpers. Backfill group assignments only for known seeded accounts; preserve IDs/codes.
3. Add voucher header/line tables, indexes and RLS policies. Keep them empty initially.
4. Add a permission-checked `post_om_voucher` RPC with balanced journal creation, idempotency and audit events. Restrict EXECUTE to authenticated; no service_role key in frontend.
5. Add owner-only and employee permission tests for voucher read/create/post/reverse.
6. Add compatibility adapters for current invoice/transaction records; compare old and new journal totals for sample periods before enabling new UI.
7. Enable Journal and Contra first; then Payment/Receipt; then Sales/Purchase and Notes only after parity tests.
8. Reconcile trial balance and opening balances before any production cutover.

Every migration must be additive, rerunnable where safe, and include explicit rollback notes. No destructive table/column drop is planned.

## 5. RLS and authorization plan

- Every new business table has non-null owner_id and tenant-scoped indexes/constraints.
- Admin is the business owner or explicitly authorized admin membership; employee access uses the existing permission model.
- Proposed permission keys: `accounts`, `journal`, `contra`, `payment`, `receipt`, `sales`, `purchase`, `notes`, `reports`, and `audit`.
- RLS policies must check both owner membership and the specific permission. UI hiding is not a security boundary.
- Posting/reversal RPCs derive the effective business owner from authenticated identity and membership; never trust owner_id supplied by the browser.
- Employee cannot alter chart of accounts, numbering configuration, membership, audit logs or posted entries unless separately granted.
- No service_role key or provider credentials in client-side code.

## 6. UI workflow

Keep the existing Tally-style page-by-page navigation and mobile support. Add:

- Masters → Groups, Ledgers, Voucher Numbering, Cost Centres.
- Vouchers → Journal, Contra, Payment, Receipt, Sales, Purchase, Debit Note, Credit Note.
- Reports → Voucher Register, Cash Book, Bank Book, Day Book, Ledger, Trial Balance.
- Voucher entry keyboard support: date, voucher number, party/account selection, line add/remove, narration, validate, save draft and post.
- Draft/Posted/Cancelled status and a clear print/export action.
- Browser Back/Forward must continue to switch screens; do not regress the current page-mode navigation.

## 7. Test matrix

| Area | Required test |
|---|---|
| Balancing | Equal debit/credit accepted; ₹0.01+ imbalance rejected |
| Lines | Zero/negative, both-sided, inactive or group account rejected |
| Tenant isolation | Owner A cannot read or mutate Owner B vouchers/accounts |
| Employee permissions | Each voucher permission independently enforced by RLS/RPC |
| Numbering | Same owner/type/series duplicate rejected; other owner may reuse |
| Posting | One journal per voucher; retry cannot double-post |
| Concurrency | Two simultaneous posts cannot post same draft twice |
| Reversal | Reversal exactly offsets original; original remains immutable |
| Audit | Create/edit/post/reverse actor, timestamp and reason captured |
| Opening balances | Debit/credit opening totals reconcile; no double count |
| Legacy bridge | Existing invoices/transactions retain their journal totals |
| Reports | Trial Balance debits equal credits; P&L and Balance Sheet reconcile |
| UI | Desktop/mobile page navigation, browser Back/Forward and keyboard flow |
| Backup | New voucher data included in backup/restore only after schema and restore ordering are verified |

## 8. Release gates and non-goals

- This milestone is a design artifact, not a claim that the live app now has all TallyPrime features.
- Do not apply SQL migrations or change live Supabase data as part of this design PR.
- Do not merge this PR without owner approval.
- No direct GST Portal filing, e-invoice or e-way bill is enabled until authorized GSP/ASP credentials, API contract, testing and applicable compliance checks are complete.
- Payroll, multi-company, multi-currency, godowns/batches and advanced costing remain later phases.
