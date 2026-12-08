# LekhaNova — Complete Accounting Software

A responsive browser-based accounting workspace branded as LekhaNova, built with HTML, CSS, JavaScript and Supabase. Each business retains its own legal and trading name; LekhaNova is the software product name.

## Current application modules

- Supabase email/password sign-in for the business owner and linked employees
- Owner business profile and Dashboard summary
- TallyPrime-style page navigation with browser Back/Forward support and keyboard shortcuts
- Party and product masters
- Sales and Purchase multi-item draft invoices with discount-aware GST calculation
- Invoice posting with stock movement and double-entry journal triggers
- GST invoice / purchase bill print layout with CGST+SGST or IGST presentation when both GSTIN state codes are available
- Party ledger, Payment / Receipt entry, outstanding summary and Day Book
- Financial overview, Trial Balance, Profit & Loss and Balance Sheet from journal entries
- Accounting voucher workflow: Journal, Contra, Payment and Receipt, with balanced debit/credit validation
- GST Return preparation: posted-invoice GSTR-1 register, GSTR-3B tax summary, and CSV exports (not direct GST Portal filing)
- Employee module visibility based on permissions

## Setup

1. Open `config.js`.
2. Keep the project URL and use the Supabase **publishable key** (or legacy anon key).
3. Never put a Supabase `service_role` key or any secret key in frontend code.
4. Publish the repository using GitHub Pages or another static hosting service.

## Database requirements

The app expects these Supabase tables: `businesses`, `parties`, `products`, `invoices`, `invoice_items`, `transactions`, `business_members`, `stock_movements`, `accounts`, `journal_entries` and `journal_entry_lines`.

Apply the migrations in order in the Supabase SQL Editor:

1. `supabase/migrations/20261130_invoice_posting_stock.sql`
2. `supabase/migrations/20261130_double_entry_accounting.sql`
3. `supabase/migrations/20261130_fix_cogs_valuation.sql`
4. `supabase/migrations/20261130_fix_net_profit.sql`
5. `supabase/migrations/20261201_business_member_permissions.sql`
6. `supabase/migrations/20261202_business_members_self_read.sql`
7. `supabase/migrations/20261201_employee_invoice_rpc_access.sql`
8. `supabase/migrations/20261202_fix_cogs_purchase_discount.sql`
9. `supabase/migrations/20261203_login_voucher_repair.sql`
10. `supabase/migrations/20261203_include_manual_vouchers_in_reports.sql`
11. `supabase/migrations/20261203_chart_of_accounts_ledger_creation.sql`
12. `supabase/migrations/20261203_employee_management.sql`
13. `supabase/migrations/20261204_product_reorder_level.sql`
14. `supabase/migrations/20261204_stock_movement_history_read_policy.sql`
15. `supabase/migrations/20261205_edit_posted_entry_records.sql`
16. `supabase/migrations/20261206_posted_invoice_correction.sql`
17. `supabase/migrations/20261206_safe_draft_invoice_delete.sql`
18. `supabase/migrations/20261206_stock_adjustments.sql`
19. `supabase/migrations/20261208_salary_payroll.sql`

The employee-management migration adds active/inactive membership handling. The salary-payroll migration adds owner-only payroll employee profiles, monthly salary runs, prorated earnings, manual deductions, paid status and payslip records; review and apply it after a backup before opening Salary & Payroll. Payroll currently does not auto-post salary payments into the Cash/Bank ledger or calculate statutory PF/ESI/PT/TDS rates. The product reorder migration adds per-item low-stock thresholds. The stock-history policy lets authorized employees read stock movement history without granting them ownership of stock records. The posted-entry migrations add controlled correction of posted invoices and atomic updates to stock movements, invoice lines, journals, GST totals and COGS; the draft-delete migration permits deletion of drafts only. Review each migration and take a database backup before applying it. GitHub Pages does **not** apply SQL migrations automatically.

The voucher repair migration creates the permission helper and accounting voucher tables/RPC in dependency order. The financial-report migration adds posted manual voucher lines to Trial Balance, P&L and Balance Sheet. The Chart of Accounts migration grants the owner permission to create additional ledgers; existing ledgers and posted entries are not changed. Take a database backup and review the migration before applying it. These SQL files are committed to GitHub; GitHub Pages does **not** apply them to Supabase automatically. Confirm that every required migration has been applied successfully before using posting, stock, vouchers, or accounting reports.

## Admin and Employee access

- The business owner can sign in directly with Supabase email/password. If the owner has no `business_members` row, the app resolves the owner to their own Auth UUID and treats that session as Admin.
- Employees use the same login form with their own Supabase Auth email/password.
- Each employee must have a `business_members` row containing the business owner's UUID in `owner_id`, the employee's Auth UUID in `user_id`, a non-admin `role`, and a `permissions` JSON object. The self-read migration lets the employee resolve only their own membership row while the owner can read their business's membership rows.
- Supported permission keys: `sales`, `purchase`, `parties`, `stock`, `reports`, and `vouchers`.
- Employee account creation/invitation and membership assignment are currently managed in Supabase; there is no in-app invite-user screen yet.
- The UI hides pages and controls the employee cannot access, but Supabase RLS and permission-checked RPC functions are the actual security boundary.

## Accounting and GST notes

- Invoice discount is allocated across invoice lines before GST is calculated.
- Posting a sale checks available stock and reduces it; posting a purchase increases stock. A new product's live stock starts from its opening quantity.
- Stock Register shows each product's live quantity, and Stock Summary shows total products, low-stock count, out-of-stock count and estimated value (quantity × product purchase rate). Set a reorder threshold on each product to control its low-stock alert.
- Stock Movement History lists purchase/sale quantities and manual adjustments with product and date filters. Authorized employees need the stock-history read-policy migration to view invoice movements; Stock Adjustment is owner/stock-permission only.
- Product master edits deliberately do not overwrite live stock. Use the Stock Adjustment form for physical-count corrections, damages, or other justified changes. Each adjustment requires a date and reason, is recorded separately from invoices, checks stock permission, prevents negative balances, and appears in Stock Movement History. Never use adjustments to rewrite an invoice.
- Cost of Goods Sold uses weighted-average posted purchase costs after allocating purchase invoice discounts proportionally to purchase lines. The final COGS migration rebuilds only the COGS/Inventory journal lines for posted sales.
- Journal entries are created by database triggers when invoices and Payment / Receipt transactions are posted.
- GST print presentation uses the seller and buyer GSTIN state codes to choose CGST + SGST or IGST. If the GSTIN state codes are unavailable, the printout labels the GST as state-unverified.
- This application is not a substitute for professional tax review. Verify GST rates, HSN, place-of-supply rules, rounding, and statutory invoice requirements before official use.

## GST Return preparation

- Summarizes posted sales and purchase invoices for a selected date range and exports working CSV reports.
- Supply classification uses seller and buyer GSTIN state codes when both are present; otherwise the row is marked unverified.
- Purchase GST is only an ITC candidate. Reconcile with GSTR-2B and check eligibility, reverse charge, blocked credits, place of supply, credit/debit notes and adjustments before filing.
- GSTR-2B reconciliation accepts the documented CSV template headers: `supplier_gstin`, `invoice_no`, `invoice_date` (YYYY-MM-DD), `taxable_value`, `igst`, `cgst`, `sgst`, optional `cess`, and `itc_eligible` (`yes`/`no`). It compares supplier GSTIN, normalized invoice number, invoice date and total tax against posted purchase invoices.
- The `itc_eligible` field is a user-declared review flag, not an automatic legal eligibility determination. Only matched invoices explicitly marked `yes` are shown as provisional ITC; all statutory eligibility checks remain manual.
- The importer does not parse the GST Portal original Excel/JSON download. Convert/map its data to the supplied CSV template first.
- CSV exports are not GSTN portal JSON. Direct filing requires an authorized GSTN/GSP/ASP integration.

## Validation status

The latest GitHub Pages build and deploy workflow completed successfully. Source-level checks cover JavaScript syntax, route-section IDs, duplicate HTML IDs, and the core invoice/stock/journal flow. A real signed-in browser test and confirmation of the live Supabase migration state are still required before calling the system production-ready.

## Employee login setup (owner-managed invitations)

Employee invitations use the Supabase Edge Function `manage-employees`. The service-role key stays server-side and must never be added to `config.js` or browser code.

1. Apply `supabase/migrations/20261203_employee_management.sql` in the Supabase SQL Editor.
2. Deploy `supabase/functions/manage-employees/index.ts` as the `manage-employees` Edge Function.
3. Set Edge Function secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and optionally `APP_SITE_URL=https://ashvinirajak.github.io/om-traders-accounting/`.
4. Configure Supabase Auth email delivery/SMTP and allow the redirect URL `https://ashvinirajak.github.io/om-traders-accounting/`.
5. Sign in as the business owner and open **Employees** to invite staff and manage access.

Only the business owner can list, invite, activate, or deactivate employees. Deactivation preserves the membership and historical accounting data. Email invitations require configured Supabase Auth email delivery and may be rate-limited by the project's SMTP settings.
