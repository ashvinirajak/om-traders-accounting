# LekhaNova multi-company phase 2


## Phase 2: business_id tenant keys (prepared for review)

A fresh read-only production audit on 2026-12-10 found:
- Zero orphan rows when mapping each of the 16 tenant tables through `owner_id -> businesses.id`.
- Zero owner mismatches across the 15 existing parent/child relationships checked (invoice items, voucher lines, journal lines, audit, stock, transactions, and payroll).
- Existing foreign keys mostly reference only a parent row ID, not the company key; therefore they do not independently prevent cross-company parent references.

The proposed migration `20261210200000_add_business_id_tenant_keys.sql`:
- Adds `business_id` to all 16 tenant tables and backfills it using the verified legacy owner mapping.
- Aborts if any row cannot be mapped.
- Adds business foreign keys and indexes, then makes the new tenant key NOT NULL.
- Adds an internal compatibility trigger: old single-company app writes can infer the only business for an owner; when an owner has multiple companies, an explicit `business_id` is mandatory. Explicit IDs must belong to the supplied legacy `owner_id`.
- Adds composite parent/child foreign keys so rows cannot reference a party, product, invoice, ledger, voucher, journal, or payroll parent from another company.
- Preserves existing FK delete semantics (CASCADE / RESTRICT / NO ACTION).

A disposable PostgreSQL 17 CI fixture exercises legacy backfill, old-app compatibility for one company, explicit company selection for a multi-company owner, and rejection of a cross-company invoice-item reference.

**Still not enabled:** this phase does not remove `businesses.owner_id` uniqueness, replace owner_id-based RLS, migrate the app's queries/RPCs/Edge Functions, or expose Create Company / Company Switcher. Those changes must ship together only after membership-aware RLS and all cross-company tests pass.
