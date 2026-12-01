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
1. Review the migration and apply it in the Supabase SQL Editor.
2. Ensure each employee has a `business_members` row with the business owner's UUID in `owner_id`, the employee's Auth UUID in `user_id`, a non-admin role, and a `permissions` JSON object.
3. The app resolves the business owner from the signed-in user's membership and uses that owner's `owner_id` for accounting records.
4. Admin members receive full access. Employee permission keys are `sales`, `purchase`, `parties`, `stock`, and `reports`.
5. Keep the `service_role` key server-side only.

The migration is additive and does not delete or rewrite existing accounting records. Before enabling employee invoice posting in production, audit the existing `post_om_invoice` and `get_om_financial_reports` RPC function definitions and grants; their definitions are stored in Supabase and are not included in this repository snapshot.

## Planned modules
Purchase, sales and GST invoices, stock, parties and ledgers, receipts/payments, outstanding, reports, exports and role-based employee permissions.

## Important
This is an initial software foundation, not yet a complete or statutory-validated accounting/GST package. Verify calculations and invoice compliance before using it for official filing or production bookkeeping.
