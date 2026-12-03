# OM TRADERS — Current Schema and Security Inventory

**Purpose:** Establish an evidence-based baseline before adding global tenant, legal-entity, currency, and country configuration.  
**Status:** Repository-source inventory only. Live Supabase schema, applied migration history, and production RLS state have not been inspected.

## 1. Repository evidence reviewed

- `README.md`
- `app.js`
- `config.js`
- `supabase/migrations/20261203_accounting_vouchers.sql`
- `supabase/migrations/20261202_private_business_backups.sql`
- `supabase/migrations/20261201_business_member_permissions.sql`

The current application is a browser-based HTML/CSS/JavaScript client using Supabase. `config.js` contains a public publishable/anon-style browser key; it explicitly warns not to place a service-role key in frontend code.

## 2. Tables referenced by the current browser application

The following table names are directly referenced by `app.js`:

| Table | Observed use in client | Owner scope observed |
|---|---|---|
| `businesses` | Business profile and dashboard | `owner_id` |
| `business_members` | Resolve employee to business owner, role, permissions | `owner_id`, `user_id` |
| `parties` | Customer/supplier masters and party ledger | `owner_id` |
| `products` | Product master and stock view | `owner_id` |
| `invoices` | Sales/Purchase invoices, draft/post status, totals | `owner_id` |
| `invoice_items` | Invoice line items | Parent invoice plus `owner_id` |
| `transactions` | Payment and Receipt | `owner_id` |
| `accounts` | Accounting ledgers | `owner_id` |
| `accounting_vouchers` | Manual Journal/Contra/Payment/Receipt register | `owner_id` |
| `accounting_voucher_lines` | Manual voucher debit/credit lines | `owner_id` |

The README and migrations also identify `stock_movements`, `journal_entries`, and `journal_entry_lines`. Backup logic references additional tables; confirm the full list from the complete backup implementation before changing backup coverage.

## 3. RPC functions observed

- `post_om_invoice` — invoice posting path.
- `get_om_financial_reports` — accounting report retrieval.
- `create_om_accounting_voucher` — inserts a balanced manual voucher and its lines.

The manual voucher RPC is SECURITY DEFINER, checks the authenticated user and `has_business_permission(owner_id, 'vouchers')`, validates ledger ownership, and writes immutable posted voucher rows. Its migration revokes direct authenticated insert/update/delete on manual voucher tables.

## 4. Existing tenant and authorization pattern

The current client resolves a business owner as follows:

1. Read the current user's `business_members` row by `user_id`.
2. If no membership owner is found, treat `auth.uid()` as the business owner/admin.
3. Otherwise use the membership's `owner_id`, `role`, and `permissions`.

The existing `has_business_permission(business_owner, permission_key)` SQL helper allows the owner directly, or a member whose role is admin, or a member with the requested JSON permission. Current known permission keys include `sales`, `purchase`, `parties`, `stock`, `reports`, and `vouchers`.

The UI hides controls based on role/permission, but the code comments correctly identify RLS and permission-checked RPC functions as the security boundary. New functionality must not rely on client-side visibility checks.

## 5. Global-readiness constraints found in current code

- Business ownership is commonly represented by `owner_id`; there is no confirmed tenant/legal-entity/branch abstraction in the inspected client and migrations.
- Money formatting is hard-coded to `Intl.NumberFormat('en-IN', { currency: 'INR' })`.
- Current UI and GST flows are India-oriented.
- The browser client directly calls Supabase tables and RPCs. Adding mobile and desktop clients safely requires stable, server-enforced domain operations and contracts.
- The current model does not demonstrate a separate transaction currency, functional currency, reporting currency, effective-dated FX rate, or immutable FX posting snapshot.
- No versioned country tax-pack abstraction was found in the inspected sources.
- Existing accounting voucher tables and RPC are owner-scoped and must remain compatible during any additive tenant/legal-entity migration.

## 6. Migration and safety risks

1. **Unknown base schema:** The inspected repository README refers to required tables, but the base table-creation migrations are not present in the inspected migration list. Column types, foreign keys, triggers, indexes, grants, and pre-existing policies must be read from the actual Supabase schema before writing organization migrations.
2. **Unknown live migration state:** GitHub migration files do not prove that the SQL was applied to the linked Supabase project.
3. **RLS policy composition:** PostgreSQL policies may be permissive or restrictive; adding a new policy without reviewing all existing policies can accidentally widen access.
4. **Owner identity compatibility:** Replacing `owner_id` with a tenant ID in-place could break existing queries, RPCs, backup/restore, and employee access. Use additive mapping and staged compatibility.
5. **Historical accounting:** Existing posted entries must not be silently revalued or recalculated when currency or tax configuration is introduced.
6. **Public browser configuration:** The publishable key is expected in browser code; privileged service-role keys and provider secrets must remain server-side.

## 7. Required live-schema verification before any schema migration

On a backed-up non-production Supabase environment, capture and review:

- `information_schema.columns` for every table listed above and all foreign keys.
- `pg_policies` including command, roles, USING, and WITH CHECK expressions.
- `pg_proc` definitions, SECURITY DEFINER flags, owners, and EXECUTE grants for all application RPCs.
- Triggers, indexes, constraints, and storage bucket policies.
- Supabase migration history and the exact applied versions.
- Representative owner/admin/employee test identities and isolated test business records (no production customer data in logs or issue comments).

Do not paste secrets, access tokens, service-role keys, OTPs, or private customer records into GitHub issues or source files.

## 8. Safe first data-model extension (proposal only)

After live schema verification, introduce additive configuration tables rather than rewriting current ownership:

- `tenant_profiles`: one-to-one compatibility mapping from existing business owner to a tenant.
- `legal_entities`: registered accounting entity under a tenant.
- `entity_memberships` or an explicit membership bridge: entity-scoped permissions where required.
- `entity_locales`: country, timezone, language/locale, fiscal calendar.
- `entity_currencies`: functional and reporting currency configuration.
- `country_rule_versions`: versioned country/tax rule-pack metadata.
- `exchange_rates`: source, effective date/time, currency pair, rate, precision and approval metadata.

These names are conceptual and must be checked against the live schema before implementation. Existing rows should map to one India-configured default entity only after the mapping is reviewed and a rollback plan is tested.

## 9. Acceptance checks for the next implementation slice

- A schema snapshot from the non-production database matches the migration assumptions.
- Existing owner/admin access is unchanged.
- Employees can access only the businesses and modules explicitly permitted.
- Cross-tenant forged IDs are rejected by RLS/RPC tests.
- Existing invoices, manual vouchers, journals, reports, and backups remain readable.
- Migration can be rolled back or restored from a verified backup.
- No live database changes are made until the migration is reviewed and explicitly applied.

## 10. Current conclusion

The repository is a useful India-first accounting foundation, but the evidence is not sufficient to safely add global tenant/entity schema yet. The immediate engineering blocker is not a missing country column: it is the absence of a verified live schema/RLS inventory and applied-migration baseline. Complete that verification first, then design the smallest additive migration.
