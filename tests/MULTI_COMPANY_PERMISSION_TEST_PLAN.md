# Multi-company permission test plan

Status: **test plan only — not executed against a database**.

This plan is the release gate for PR #43 and its stacked prerequisites (#40 and #42). Run it only against a disposable Supabase project or a local Supabase stack after applying the migrations in order. Never use the production OM TRADERS project for fixture creation or destructive negative tests.

## 1. Test identities and fixture

Create these test identities through Supabase Auth (not by inserting directly into `auth.users`):

- **Owner O**: owns Company A and Company B.
- **Admin A**: active admin membership in Company A only.
- **Employee A**: active employee membership in Company A only, with sales permission but no vouchers/reports permission.
- **Employee AB**: active employee membership in both Company A and Company B, with different permissions per company.
- **Inactive A**: inactive membership in Company A.

Create separate, clearly prefixed fixture records in both companies: one customer, one supplier, one product, one draft invoice, one posted invoice, one transaction, one account, and one voucher with lines. Keep a record of fixture IDs so cleanup is exact.

## 2. Identity and company resolution

For each identity, sign in through the normal application and verify:

- Owner O sees A and B, and the active company defaults to a valid owned company.
- Admin A and Employee A see only A.
- Employee AB sees only companies with active memberships and gets the correct role/permissions for the selected company.
- Inactive A cannot resolve Company A or load its data.
- A user with no owned company and no active membership is not silently treated as an owner of another user's company.
- A stale `localStorage` company ID is ignored when it is not in the user's accessible company list.

## 3. Row isolation matrix

Run each check with a real authenticated user JWT/session for the named identity. Do not use the service-role key to prove RLS behavior.

| Table / resource | Owner O | Admin A | Employee A | Employee AB in B | Cross-company negative |
|---|---|---|---|---|---|
| businesses | Read A and B | Read A only | Read A only | Read B only | Cannot read unrelated company |
| business_members | Manage memberships per allowed company | Manage A only if policy allows admin | Self row only | Own active membership rows | Cannot list or alter another company's members |
| parties, products | A and B | A | Only permitted A data | Only permitted B data | Cannot read or write B from A session |
| invoices, invoice_items | A and B | A | Sales-permission scope | B only | Cannot read, insert, update, or delete another company's rows |
| transactions | A and B | A | Only permission-allowed operations | B only | Cannot attach a foreign party or invoice |
| stock_movements | A and B read | A read | A read | B read | Direct client writes remain denied |
| accounts, journals, vouchers, voucher lines | A and B | A | Permission-gated | B only | Cannot access foreign-company ledgers or vouchers |

For every table with write access, test both a valid same-company write and an attempted cross-company write. For UPDATE, try changing `business_id` from A to B. For relationship tables, try referencing a party, product, invoice, or account from the other company. Expect denial or zero affected rows, and confirm no foreign row was created.

## 4. RPC and posting checks

- `create_om_business`: Owner O can create a new company; Admin A, Employee A, Employee AB, and unauthenticated requests are denied.
- `get_om_financial_reports`: a user with reports permission gets only the selected company's figures; no permission, null ID, and foreign company ID are denied.
- `create_om_accounting_voucher`: valid balanced voucher succeeds for an authorized company; reject unbalanced lines, fewer than two lines, negative amounts, both debit and credit on one line, zero-value lines, foreign-company account IDs, wrong owner ID, invalid type, missing number/date, and missing permission.
- `post_om_invoice`: authorized same-company invoice posts and produces only same-company journal/stock records; wrong-company party/product, inactive membership, and missing sales/purchase permission are denied.
- Verify any failure during voucher or invoice posting rolls back the header and all child/journal/stock rows (no partial posting).

## 5. UI workflow checks

- Create Company B while Owner O is signed in; confirm Company A and its existing data remain unchanged.
- Company switching remains disabled until all database and UI isolation checks pass.
- After switching is enabled in a later change, switch A → B → A and verify every dashboard, list, detail, report, voucher, backup/export, and form reloads against the selected `business_id`.
- Refresh the browser and sign out/in; verify the selected company is restored only if still accessible.
- Employee AB must receive B's role and permissions when B is selected, not A's cached permissions.
- Verify profile edits update only the selected company.

## 6. Release evidence

Record the following before considering the feature ready:

- Supabase project/environment name (must be disposable or local), migration versions applied, and test date.
- Identity role and company membership used for each test (never record passwords, access tokens, or secret keys).
- Expected result, actual result, and evidence for every negative cross-company test.
- Row counts before and after rollback tests, confirming no partial records remain.
- Security and performance advisor results.
- Confirmation that the live OM TRADERS project has not been modified.

Passing static SQL guardrails or a successful web/Android build is not a substitute for this runtime test matrix.
