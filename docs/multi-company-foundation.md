# LekhaNova Multi-Company Foundation

## Status

Design and implementation checklist only. This branch does not change the live database, existing OM TRADERS records, or production authentication. No paid Supabase branch or service is required.

## Confirmed product rules

- One login can create and manage multiple companies.
- Each company has separate profile, employees, ledgers, vouchers, invoices, stock, GST records, reports, and backups.
- Employees are assigned to a specific company and receive company-scoped permissions.
- Every newly created company receives its own 3-month free trial.
- After trial expiry, preserve all records. Upgrade or export remains available; restrict new posting only after server-side subscription enforcement is ready.
- Pricing and paid-plan limits remain configurable and are not invented in this implementation.
- Existing OM TRADERS data must remain unchanged and accessible throughout rollout.

## Current database facts verified read-only

- `businesses` has one row for OM TRADERS and a UNIQUE constraint on `owner_id`.
- `business_members` maps `owner_id` (Auth user) to `user_id`, with UNIQUE(owner_id,user_id).
- Existing accounting tables use `owner_id` as the tenant key; many foreign keys still point to `auth.users`.
- Current app resolves one `businessOwnerId` and filters accounting tables by `owner_id`.
- Current signup trigger provisions one business per new Auth user.
- Existing data currently maps to the OM TRADERS business; read-only orphan checks for parties, products, invoices, and transactions returned zero.
- SECURITY DEFINER RPCs and journal/stock triggers use the old owner-based model and must be reviewed and upgraded before multiple companies are enabled.

## Target tenancy model

Use `businesses.id` as the company/tenant identifier (`business_id`). Keep legacy `owner_id` during a compatibility period; do not repurpose it as a company identifier because it has Auth-user foreign keys and existing RLS/RPC dependencies.

### New membership model

Create `business_memberships` with:
- `business_id` -> businesses.id
- `user_id` -> auth.users.id
- `role` (owner/admin/employee)
- `permissions` JSONB
- `is_active`
- created/updated timestamps
- UNIQUE(business_id,user_id)

A user may own or be an employee in multiple companies. Company ownership is represented by a membership row, not by a globally unique owner_id on businesses.

### Data model migration

Add nullable `business_id` columns to every tenant-owned table before making them NOT NULL:
- parties, products, invoices, invoice_items, transactions, stock_movements
- accounts, journal_entries, journal_entry_lines
- accounting_vouchers, accounting_voucher_lines
- invoice_edit_audit, stock_adjustments
- payroll_employees, payroll_runs, payroll_items

Backfill existing rows by joining each row's legacy `owner_id` to `businesses.owner_id`. Validate that no rows remain unassigned and that all parent/child rows resolve to the same business before enforcing NOT NULL and composite tenant-safe foreign keys.

### Authorization

- Add a company-aware permission function that resolves `auth.uid()` through `business_memberships`.
- Add company-scoped SELECT/INSERT/UPDATE/DELETE RLS policies to every tenant-owned table.
- Use `business_id` in all client reads/writes and all new RPCs.
- Keep old RPCs available for the legacy single-company app until the new app is fully migrated; do not silently change their argument meaning.
- Update invoice posting, journal creation, stock movements, COGS, payroll, and audit triggers to propagate and validate `business_id`.
- Ensure child rows cannot reference a parent from another company.
- SECURITY DEFINER routines must validate authenticated user membership and company permissions internally.

## Subscription model

Create a company-scoped subscription/trial record:
- business_id (unique)
- plan_code (trial/free/paid plan key)
- status (trialing/active/expired/cancelled)
- trial_started_at
- trial_ends_at (trial start + 3 calendar months)
- current_period_start / current_period_end
- created_at / updated_at

Trial creation must happen atomically when a new company is created. Existing OM TRADERS should not be silently enrolled into a newly started trial. On expiry, never delete or cascade-delete company data. Read-only/export and upgrade screens remain available. Enforce write restrictions in server-side RPCs/RLS only after the complete subscription-aware write path has been tested.

## Required rollout stages

1. **Compatibility foundation:** add membership/subscription tables and nullable business_id columns; backfill existing company IDs; add indexes. No frontend switcher yet.
2. **Data integrity and authorization:** add tenant-safe foreign keys, membership functions, RLS, and v2 RPC/trigger functions. Verify cross-company denial using two test users/companies in an isolated free test environment; do not create a paid Supabase branch.
3. **Application migration:** company picker/create-company UI; persist selected company in session state; scope every query and mutation by business_id; migrate employee invitations to company-scoped membership.
4. **Trial and plans:** start a separate 3-month trial per company; add admin subscription views; enforce expiry without data loss; add configurable paid plans later.

## Release gates (must all pass before production DB migration)

- A full inventory of all table columns, constraints, indexes, policies, triggers, functions, storage policies, and Edge Functions.
- SQL migration reviewed as one complete, repeatable, forward-only migration with a documented rollback/recovery plan.
- All legacy records backfill to exactly one business.
- Existing OM TRADERS record counts and financial totals match before/after.
- Two-company isolation tests pass for every module and every RPC, including direct API calls.
- Employees can belong to different companies with different permissions.
- Invoice/journal/stock/payroll triggers remain company-scoped.
- Trial expiry preserves all data and blocks only the intended write operations.
- Supabase security/performance advisors checked.
- User explicitly approves the production migration after reviewing the final SQL.

## Non-goals for this stage

- No production schema writes.
- No deletion or renaming of existing owner_id columns.
- No paid compute, paid SMTP, paid Supabase branch, or additional project.
- No made-up subscription prices or usage quotas.


## Company serial number (display identifier)

- Assign every company a globally unique, automatically generated, permanent serial number at company creation.
- Display format: `OMTLN0072521`, `OMTLN0072522`, `OMTLN0072523` (seven-digit numeric sequence after the fixed prefix; expand naturally if the sequence exceeds seven digits).
- The sequence is global across LekhaNova, not restarted per login or owner. This makes a serial number unambiguous when support/admin staff search across customers.
- Use the requested company-number format `OMTLN` + a seven-digit sequence. The existing OM TRADERS company should receive `OMTLN0072521` only after the migration checks that this identifier is unused; subsequent companies receive `OMTLN0072522`, `OMTLN0072523`, and so on. Before assigning it, migration must check that no serial number already exists and preserve any previously issued identifier.
- Store it in a dedicated `company_serial_no` column with a UNIQUE constraint and NOT NULL after backfill. Generate it on the server/database using a sequence or equivalent atomic allocator; never calculate it in browser code or from row counts.
- Never reuse a number after a company is archived/deleted. Company rename, owner change, or employee changes must not alter it.
- Show the serial number in Company Switcher, Company Profile, Admin Panel, support lookup, and company list/search.
- Keep `businesses.id` (UUID) as the internal relational/security key. The serial number is a human-friendly reference only, not an authorization token and not a replacement for UUID/RLS checks.
- Migration release gate: verify all existing companies have exactly one unique serial, concurrent company creation cannot duplicate a number, and existing OM TRADERS data/counts/totals remain unchanged.


## Verified implementation audit (read-only, 2026-12-10)

The current production schema and `main` app were inspected without modifying the database.

### Current blockers confirmed
- `businesses.owner_id` is UNIQUE, so the current schema allows one business per owner.
- The current signup trigger `provision_business_for_new_user()` creates a business using `owner_id = auth.users.id` and inserts an owner row in `business_members`; it uses `ON CONFLICT (owner_id) DO NOTHING`.
- `app.js` resolves one `businessOwnerId` in `loadBusinessContext()` and most accounting reads/writes filter by `owner_id`. The UI currently has one company label/profile and no real company selector.
- `business_members` is currently keyed by `owner_id,user_id`, not `business_id,user_id`.
- Tenant-owned records span parties, products, invoices, invoice_items, transactions, stock_movements, accounts, journal_entries, journal_entry_lines, accounting_vouchers, accounting_voucher_lines, invoice_edit_audit, stock_adjustments, payroll_employees, payroll_runs, and payroll_items. Child-table foreign keys currently reference parent row IDs without a company component.
- Existing `businesses.id` is the natural stable internal tenant key. Keep it as UUID; use `company_serial_no` only as a unique human-readable identifier.

### Required safe rollout
1. Create a database-backed atomic serial allocator and add `businesses.company_serial_no` with a unique constraint. Backfill existing businesses only after checking for collisions; preserve any already-issued value. For the first legacy company, use `OMTLN0072521` only if unused. New companies continue from the reserved sequence.
2. Add a company-membership relation keyed by `business_id,user_id`, preserving legacy `business_members` during compatibility.
3. Add nullable `business_id` to every tenant table listed above; backfill via the existing `owner_id -> businesses.id` mapping. Verify no null/orphan/mismatched parent-child references before adding NOT NULL and composite tenant-safe foreign keys.
4. Add company-aware RLS and authorization helpers that derive access from the authenticated user's active membership. Never trust a client-supplied owner/business ID as authorization.
5. Add new company-aware RPC versions and update triggers/Edge Functions to validate membership and carry `business_id`. Keep existing RPC signatures until all callers are migrated and tested.
6. Update the app to load the user's authorized company list, select a company, persist the active company safely, and scope every read/write/export/backup/payroll operation to its `business_id`. A company switch must refresh all workspace state.
7. Test two companies under one login, two users sharing one company, employee permissions, cross-company reads/writes, RPCs, triggers, backup/restore, and trial expiry. Confirm existing OM TRADERS row counts, ledger balances, stock, invoices, and reports are unchanged.

### Explicitly not done
- No production DDL, data update, RLS policy change, Edge Function deployment, or company creation has been performed.
- No paid Supabase branch or compute has been created.
- No company serial number has yet been assigned in production. `OMTLN0072521` is the approved target format/example, not a live database value.


### Additional security inventory
- The current schema has existing owner/admin/member read and write RLS policies across the accounting tables. These policies cannot be bulk-replaced with a broad policy; each must be rewritten and tested against company membership and module permissions.
- Existing business/accounting triggers include: auth-user business provisioning, chart-of-accounts seeding after business insert, invoice-posting journal creation, invoice COGS refresh, and transaction journal creation. Each must propagate and validate the correct `business_id` when multi-company support is introduced.
- The current database exposes nine SECURITY DEFINER accounting/permission functions to authenticated users (voucher create/update, invoice draft/create/update, stock adjustment, draft deletion, transaction update, and the legacy permission/admin helpers). Before a company-aware release, inspect every body and grant, ensure authorization is derived from `auth.uid()` plus active company membership, and introduce versioned company-aware RPCs. Do not revoke or repurpose old RPCs until app compatibility is proven.
- The `manage-employees` Edge Function currently has platform `verify_jwt=false`; its handler must explicitly validate the caller's bearer token with Supabase Auth and verify active membership/role for the selected company before any employee operation.
- The production schema inventory currently reports RLS enabled on all listed public tables. This is a useful baseline, not proof that cross-company isolation is implemented.



## Company serial migration implementation

A first additive migration has been authored at `supabase/migrations/20261210190000_add_company_serial_number.sql`.

It:
- Adds `businesses.company_serial_no` without changing legacy `owner_id`.
- Backfills existing companies in stable `created_at,id` order, reserving `OMTLN0072521` as the first value when no earlier serial has been assigned.
- Uses a database sequence for future serials; the database trigger overrides caller-supplied values on insert and rejects serial edits.
- Adds a unique index, format check, and NOT NULL requirement.
- Keeps the internal UUID `businesses.id` unchanged and does not use the serial as an authorization token.

A disposable PostgreSQL 17 CI fixture and verification script were added:
- `supabase/tests/company_serial_number_setup.sql`
- `supabase/tests/company_serial_number_verification.sql`
- `.github/workflows/company-serial-number-sql-test.yml`

The CI test inserts a temporary company and verifies that the existing OM TRADERS receives `OMTLN0072521`, the next test company receives `OMTLN0072522`, duplicates are blocked, and the serial is immutable.

**Scope boundary:** this migration does not yet enable multiple companies per login. The existing unique `businesses.owner_id` constraint, owner_id-based RLS, employee membership mapping, and app query filters remain unchanged. Create Company and Company Switcher must remain unavailable until the company_id/business_id tenancy migration and full isolation tests are complete.
