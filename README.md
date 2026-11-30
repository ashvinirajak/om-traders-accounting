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

Row Level Security must remain enabled. Employee access is not enabled in this first frontend foundation; employee policies and permission checks must be securely completed before issuing employee accounts.

## Planned modules
Purchase, sales and GST invoices, stock, parties and ledgers, receipts/payments, outstanding, reports, exports and role-based employee permissions.

## Important
This is an initial software foundation, not yet a complete or statutory-validated accounting/GST package. Verify calculations and invoice compliance before using it for official filing or production bookkeeping.
