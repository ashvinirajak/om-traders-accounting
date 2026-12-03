# AccuBooks multi-company architecture plan

## Goal

Allow one authenticated user to own and switch between multiple independent companies. Each company must have its own legal profile, GSTIN, financial year, masters, vouchers, invoices, inventory, journals, reports, and backups. Existing OM TRADERS records must remain attached to the original company without data loss.

## Current schema constraints discovered

- `businesses` is keyed by `owner_id` and the application reads/writes one profile with `maybeSingle()` and `upsert(..., { onConflict: "owner_id" })`.
- Accounting tables use `owner_id` as the tenant boundary: parties, products, invoices, invoice_items, transactions, stock_movements, accounts, journal_entries, journal_entry_lines, accounting_vouchers, and accounting_voucher_lines.
- Existing policies and security-definer RPCs authorize access by `auth.uid()` or `business_members.owner_id`.
- The browser app has dozens of owner-scoped queries and inserts; changing only the header selector would mix companies' books.
- Backups currently use the owner ID as their storage folder.

## Target model

1. `companies`: one row per company, with immutable UUID, legal/trading name, GSTIN, address, country, currency, and financial-year settings.
2. `company_members`: maps authenticated users to companies with role and granular permissions. An owner can be a member of many companies; employees can be members of one or more companies.
3. Every accounting and operational row receives a non-null `company_id`. Existing rows are backfilled to the legacy OM TRADERS company before any UI switch is enabled.
4. Keep `owner_id` during a compatibility period for audit/legacy ownership, but make `company_id` the data-isolation key.
5. Enforce membership in RLS and all security-definer RPCs. Client-side filtering is not a security boundary.
6. Add composite uniqueness and foreign keys where appropriate, e.g. company-scoped account codes, invoice numbers, and voucher numbers.
7. Move backup paths to company IDs while retaining a restore path for existing owner-folder backups.

## Safe migration sequence

- Phase A — inventory and baseline: confirm live table columns, unique constraints, triggers, RPC signatures, policies, and backup bucket policies from the actual Supabase schema. Take and verify a restorable backup.
- Phase B — additive schema: create companies and company_members; create the legacy company for every current owner; add nullable company_id columns and indexes; backfill all existing records; add consistency checks and membership helper functions. Do not drop owner_id or relax existing policies.
- Phase C — dual-write application: load a selected company, add company_id to every insert/RPC/backup, and scope every read/update/delete by selected company. Preserve existing owner_id writes until all old paths are migrated.
- Phase D — security cutover: add company-membership RLS to every table and nested invoice/voucher relation; harden RPCs against forged company IDs; test owner, employee, cross-company denial, and unauthenticated access.
- Phase E — user experience: company switcher, create-company flow, company settings, active company indicator, and confirmation before switching with unsaved forms.
- Phase F — verification: automated isolation tests, accounting reconciliation per company, backup/restore per company, and regression tests for the existing OM TRADERS company. Only then remove legacy policies/constraints in a separate migration.

## Release gates

- Never expose the company switcher before all tables, RPCs, reports, storage paths, and policies are company-aware.
- Do not automatically duplicate OM TRADERS balances or masters into a second company.
- Do not run destructive migrations or alter live Supabase data without a verified backup and explicit owner approval.
- The customer self-registration change is a prerequisite branch; this plan is stacked on that branch and must be merged after it.
- No live database inspection or end-to-end Supabase test has been performed as part of this planning commit.
