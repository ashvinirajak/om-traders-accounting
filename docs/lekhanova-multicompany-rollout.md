# LekhaNova Multi-Company Rollout (Free-tier safe plan)

## Safety rules
- Do not create a paid Supabase project or branch.
- Do not run schema writes against the live project until the migration and app changes have been reviewed and tested.
- Preserve the existing OM TRADERS records and current owner_id-based access during the compatibility period.
- Never expose service_role credentials in browser code.
- Treat Row Level Security as the security boundary; UI filtering is not authorization.

## Confirmed current-state findings (2026-12-10)
- The public schema has 18 tables containing owner_id and no business_id column.
- businesses has UNIQUE(owner_id), which currently enforces one business per owner.
- business_members has UNIQUE(owner_id, user_id), with admin/employee roles.
- Signup trigger provision_business_for_new_user() inserts one businesses row and an admin membership, using ON CONFLICT(owner_id) DO NOTHING.
- The app's loadBusinessContext() selects a single membership by user_id and all accounting queries filter by owner_id.
- Existing OM TRADERS data must remain attached to its existing businesses.id; do not reset or recreate it.
- SECURITY DEFINER RPCs and employee-management Edge Function need an authorization review before tenant keys are changed.

## Target behavior
- One login can own or access multiple companies.
- Each company has isolated profile, members, accounting, inventory, GST, payroll and reports.
- Company switcher selects the active company; every query and write is scoped to it.
- A new company receives its own 3-calendar-month trial.
- The existing OM TRADERS company is grandfathered; migration must not silently start or reset its trial.
- Trial expiry never deletes data. Expired companies retain read-only access and export/upgrade paths.
- No plan prices or quotas are hard-coded until the product owner defines them.

## Required implementation sequence
1. Inventory every table, foreign key, RLS policy, trigger, RPC and Edge Function that uses owner_id.
2. Design an additive migration: add nullable business_id to every tenant-owned table; map all legacy rows to the existing businesses.id; add indexes and validated foreign keys; introduce company-scoped memberships and subscriptions; only later make business_id mandatory.
3. Replace the one-business uniqueness rule and revise signup/company creation to create a company plus admin membership and trial atomically.
4. Update all browser queries, forms, exports, backup/restore, RPCs and Edge Functions to use the active business_id.
5. Rewrite RLS policies to check active membership in that business, and test cross-company isolation with two test users.
6. Add subscription enforcement server-side. Expired trial means read-only, not deletion.
7. Validate OM TRADERS row counts and key financial totals before/after; only then prepare production rollout.

## Free-tier validation strategy
Use local/static checks, GitHub branch commits, SQL review and available existing project features. Do not create a Supabase branch or incur any extra cloud cost. Because a free-tier live database has no isolated paid branch, no destructive or tenant-model schema migration should be applied to production until a safe test method is available and the owner explicitly approves deployment.
