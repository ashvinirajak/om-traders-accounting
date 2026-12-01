# OM Traders Online Accounting Software

A responsive browser-based accounting workspace for OM TRADERS, built with HTML, CSS, JavaScript and Supabase.

## Current foundation
- Supabase email/password login
- Owner business profile setup
- Dashboard summary for posted sales, purchases, customers and products
- Responsive layout for desktop and mobile
- Supabase client configuration kept in `config.js`

## Setup
1. Open `config.js`.
2. Keep the project URL and replace the placeholder with your Supabase **publishable key** (or legacy anon key).
3. Do not put a Supabase `service_role` key or any secret key in frontend code.
4. Publish the repository using GitHub Pages or another static hosting service.

## Database
The app expects these existing Supabase tables: `businesses`, `parties`, `products`, `invoices`, `invoice_items`, `transactions`, and `business_members`.

Row Level Security must remain enabled. Business-member access is implemented by the additive migration `supabase/migrations/20261201_business_member_permissions.sql`.

### Enable employee access safely
1. Review and apply `supabase/migrations/20261201_business_member_permissions.sql` in the Supabase SQL Editor.
2. Then apply `supabase/migrations/20261201_employee_invoice_rpc_access.sql` in the Supabase SQL Editor. This follow-up allows Sales/Purchase staff to read the party/product lists needed for vouchers, posts invoices against the business owner's stock ledger after checking the matching permission, and resolves reports for members with the `reports` permission.
3. Ensure each employee has a `business_members` row with the business owner's UUID in `owner_id`, the employee's Auth UUID in `user_id`, a non-admin role, and a `permissions` JSON object.
4. The app resolves the business owner from the signed-in user's membership and uses that owner's `owner_id` for accounting records.
5. Admin members receive full access. Employee permission keys are `sales`, `purchase`, `parties`, `stock`, and `reports`.
6. Keep the `service_role` key server-side only.

Both migrations are additive and do not delete or rewrite existing accounting records. They are committed to GitHub but are not automatically applied to the Supabase database; run them in the stated order before testing employee access. The follow-up keeps report access read-only through RLS and checks invoice type permissions inside the posting RPC.

## Planned modules
Purchase, sales and GST invoices, stock, parties and ledgers, receipts/payments, outstanding, reports, exports and role-based employee permissions.

## Important
This is an initial software foundation, not yet a complete or statutory-validated accounting/GST package. Verify calculations and invoice compliance before using it for official filing or production bookkeeping.
