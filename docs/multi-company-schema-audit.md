# Multi-company implementation audit (2026-12-10)

## Scope and safety

This is a read-only audit of the existing LekhaNova production schema and deployed employee function, prepared before enabling Create Company or Company Switcher.

- No production DDL, data writes, policy changes, or function deployments were performed.
- No Supabase development branch or additional paid resource was created.
- Existing OM TRADERS records remain on the legacy owner-scoped model.

## Verified current architecture

### Business and membership model

- `businesses` currently has a unique constraint on `owner_id`, so one auth user can own only one business row.
- `business_members` has a unique constraint on `(owner_id, user_id)`.
- The current browser app resolves one `businessOwnerId` from the signed-in user and then scopes accounting queries by `owner_id`.
- The current signup provisioning migration creates one business per new auth user; it is not a multi-company provisioning path.
- The app currently shows a single company label in Gateway and does not load a company list or selected `business_id`.

### Tenant data tables

The verified tenant tables requiring company scoping are:

`parties`, `products`, `invoices`, `invoice_items`, `transactions`, `stock_movements`, `accounts`, `journal_entries`, `journal_entry_lines`, `accounting_vouchers`, `accounting_voucher_lines`, `invoice_edit_audit`, `stock_adjustments`, `payroll_employees`, `payroll_runs`, and `payroll_items`.

Current foreign keys generally connect child records by row ID only (for example invoice items to invoices, invoice to party, voucher lines to vouchers/accounts, journal lines to journal entries/accounts, payroll items to runs/employees, and stock movements to invoice/product rows). The migration must add tenant-safe composite relationships or equivalent validated constraints so a child row cannot point into another company.

### Existing RLS policy inventory

The current public schema has owner-scoped and employee-read policies across 18 tables. Examples include `parties_owner_access`, `invoices_owner_access`, `products_owner_access`, `transactions_owner_access`, `accounts_owner_all`, and read-only member policies using `has_business_permission(owner_id, ...)`.

These policies authorize by legacy `owner_id`; they do not yet express a company membership keyed by `business_id`. A frontend company selector alone would therefore not provide tenant isolation.

### Database functions and triggers

The audit found existing SECURITY DEFINER routines that participate in accounting, authorization, and provisioning, including:

- Voucher/invoice/stock-adjustment create and update routines.
- `has_business_permission`, `is_business_admin`, and `is_business_member`.
- Invoice and transaction journal triggers, invoice COGS refresh, chart-of-accounts seeding, and signup provisioning.

Existing RPC signatures accept `p_owner_id` or legacy owner identifiers. Do not repurpose those arguments in place. Introduce company-aware v2 entry points, verify membership and permissions server-side, and keep old RPCs until the app migration is complete and verified.

### Employee Edge Function

The deployed `manage-employees` function has `verify_jwt=false`, but its body does explicitly validate the bearer token using `auth.getUser(token)`. It then checks the signed-in user against a business row by `owner_id` and creates/list/updates memberships by `owner_id`. It is therefore still single-company and must be redesigned to accept a selected `business_id`, verify the caller's admin membership in that exact company, and never trust a client-supplied owner ID.

## Required safe implementation sequence

1. Add a company membership model keyed by `business_id` and `user_id`, with role, permissions, active state, and uniqueness per company/user.
2. Add nullable `business_id` to every tenant table listed above; backfill existing rows using the matching `businesses.id` for each legacy `owner_id`.
3. Run explicit orphan, duplicate, and cross-company reference checks before making `business_id` mandatory.
4. Add tenant-safe composite foreign keys and indexes for parent-child records.
5. Add company-aware RLS policies and permission helpers. Keep legacy policies only during a controlled compatibility period; remove them only after all app and RPC paths are company-aware.
6. Add company-aware RPC v2 and update all triggers to propagate and validate `business_id`. Keep old RPCs until cutover.
7. Update `manage-employees` to authorize company admins against the requested business and test employee access in two companies.
8. Update app startup to load all memberships, select an active company, and scope every query/write by the selected `business_id`.
9. Add a per-company 3-month trial and subscription state. Trial expiry must preserve data and allow read-only/export/upgrade; no automatic deletion.
10. Test with two separate companies and at least one employee in each. Prove cross-company reads, writes, RPC calls, linked records, reports, and employee actions are denied. Compare OM TRADERS row counts and accounting totals before and after.

## Release gates

Do not expose a working Create Company flow or switch company in production until all of the following are true:

- The full migration has been reviewed and run in a free local/test environment.
- All tenant tables, foreign keys, RLS policies, RPCs, triggers, Edge Functions, and backup/storage paths are company-aware.
- Two-company isolation tests pass, including employees with different permissions.
- Existing OM TRADERS record counts and key financial totals match the pre-migration baseline.
- The production migration has a verified backup and explicit owner approval.

## Product decisions already confirmed

- A user may manage multiple companies from one login.
- Each company receives its own 3-month free trial.
- After trial expiry, data is retained; new work is limited until upgrade, while read-only/export/upgrade remains available.
- Pricing and plan limits are not yet decided and must not be invented.
- All development must remain within the user's zero-cost constraint.
