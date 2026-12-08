# LekhaNova Phase 1 Read-only Audit — 2026-12-08

## Scope and safety

This was a read-only inspection of the live Supabase project and the current GitHub main branch. No SQL DDL/DML, migrations, business-record updates, deletes, or Edge Function deployments were performed. The audit did not retrieve or record user email addresses, credentials, API keys, or private message content.

## Live database inventory

- PostgreSQL 17 project is active.
- 18 tables were found in the public schema; all 18 have Row Level Security enabled.
- Existing accounting tables include businesses, parties, products, invoices, invoice_items, transactions, stock_movements, accounts, journal_entries, journal_entry_lines, accounting_vouchers and accounting_voucher_lines.
- Payroll tables are present: payroll_employees, payroll_runs and payroll_items.
- Audit and stock correction tables are present: invoice_edit_audit and stock_adjustments.
- Current business table has one business row and retains the owner-based unique constraint. The current production schema is therefore still single-business-per-owner.
- The live migration history contains 13 recorded migrations through the debit/credit note and payroll migrations. The open company-management PRs are not applied to the live database.

## Accounting integrity checks

Read-only aggregate checks returned:

- 32 posted invoices: 21 sales and 11 purchases.
- 53 journal entries and 180 journal lines.
- Zero unbalanced journal entries.
- Zero posted invoices missing their invoice journal.
- Zero invoice journals without a matching invoice.
- All 4 product current-stock balances match opening stock + posted stock movement net + stock adjustments.
- No manual accounting vouchers have been posted yet (0 rows in accounting_vouchers).
- Payroll currently has 1 employee, 2 salary runs and 2 payroll items.

### Balance Sheet / Net Profit defect found

The live `get_om_financial_reports()` function contains a sign error in its `v_profit` calculation. It currently adds expense balances to income balances instead of subtracting expenses. The frontend currently recomputes Net Profit from the P&L rows, which masks this error in the visible report, but the RPC's `totals.net_profit` and its generated `Current Period Profit` Balance Sheet row are wrong for any caller relying on the database result directly.

Independent read-only ledger aggregation shows:
- Assets: ₹623,231.22
- Liabilities: ₹621,374.17
- Equity before current-period profit: ₹0.00
- Correct Net Profit: ₹1,857.05
- Balance Sheet difference after adding correct profit: ₹0.00

The function's current sign logic would instead calculate ₹753,661.45 by adding the ₹375,902.20 COGS balance to ₹377,759.25 income. The intended correction is to make the expense branch subtract expense balances. The P&L detail rows should continue to show expense balances as positive values.

No live fix was applied during this audit. The correction should be delivered as a new, reviewed Supabase migration and validated against a disposable database before production application.

## Supabase security and performance findings

The Supabase database checks completed. Findings include:

1. **Auth hardening:** Leaked Password Protection is disabled. Enable it in Supabase Auth settings after checking the current user password/reset experience.
2. **SECURITY DEFINER RPC warnings:** The advisor reports nine SECURITY DEFINER functions callable by authenticated users. Review confirms that the primary public write RPCs inspected check authentication and the relevant business permission/ownership before mutation; internal trigger helpers are not executable by authenticated users. Keep this as a focused code-review item and do not blanket-revoke functions needed by the app.
3. **RLS performance:** Ten owner-based policies call auth functions without wrapping them in a scalar SELECT, which may cause repeated evaluation at scale.
4. **Policy duplication:** Eight tables have multiple permissive SELECT policies. These appear to combine owner access with employee read access; simplify only after role-by-role tests because permissive policies are OR-combined.
5. **Indexes:** Nineteen foreign-key columns are missing covering indexes. Add only after checking query plans and index size.
6. **Backup verification:** A dated backup schema exists, but the presence of copied tables is not proof of a successful restore. A restore drill into an isolated disposable database is still required. Advisor warnings about missing primary keys apply to the snapshot-copy schema and should not be "fixed" by altering production accounting tables.

## Multi-company status

The current live database remains single-business-per-owner. GitHub PRs #40, #42 and #43 are open and stacked:

- #40: Gateway and initial multi-company schema foundation.
- #42: company-scoped invoice posting and journal entries.
- #43: company creation and company-aware employee, report and voucher flows.

Their own descriptions state that migrations have not been applied to production and that disposable-database, cross-company permission, invoice, stock, voucher and report tests are still pending. Do not merge or activate company switching until the complete ordered migration chain and tenant-isolation tests pass. This is important to avoid cross-company data exposure or disruption of the existing OM Traders records.

## Phase 1 next actions

1. Prepare and test a new migration correcting the financial report RPC sign error; verify Trial Balance, P&L and Balance Sheet totals before production application.
2. Test invoice save/reload/edit for Sales and Purchase, including stock movement, GST totals, journal creation and audit history.
3. Add role-based tests for owner/admin/employee permissions, especially employee report access and cross-business denial.
4. Complete a backup restore drill in a disposable environment.
5. Only after accounting correctness is certified, implement Godown/Warehouse and the expanded report catalogue.

## Release decision

The current live database passes the basic journal-balance and stock-quantity consistency checks performed in this audit. It is not yet certified production-ready: the financial-report RPC sign defect, auth hardening, role-based end-to-end testing, backup restore verification and multi-company migration validation remain open.
