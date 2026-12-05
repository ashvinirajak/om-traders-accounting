-- Multi-company membership primitives.
-- Depends on 20261205_multi_company_scope_foundation.sql.
-- Additive only: existing owner_id-based policies and application queries remain
-- unchanged until a later coordinated migration updates every access path.

begin;

-- Authorization helpers live in a non-exposed schema. Authenticated callers
-- need schema usage to invoke them from RLS policies and trusted RPCs.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- One user may belong to multiple companies, but only once per company.
create unique index if not exists business_members_business_user_uidx
  on public.business_members (business_id, user_id)
  where business_id is not null;

create index if not exists business_members_user_business_active_idx
  on public.business_members (user_id, business_id)
  where is_active = true;

-- Owners are members implicitly. Employees/admins are members through an
-- explicit business_members row. Client-selected company IDs are never trusted
-- without this database-side check.
create or replace function private.is_business_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.businesses b
     where b.id = p_business_id
       and b.owner_id = (select auth.uid())
  )
  or exists (
    select 1
      from public.business_members bm
     where bm.business_id = p_business_id
       and bm.user_id = (select auth.uid())
       and bm.is_active = true
  );
$$;

-- Permission check scoped to one business. Owners and business admins have
-- full access; employees receive only explicitly enabled JSON permissions.
create or replace function private.has_business_scope_permission(
  p_business_id uuid,
  p_permission text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.businesses b
     where b.id = p_business_id
       and b.owner_id = (select auth.uid())
  )
  or exists (
    select 1
      from public.business_members bm
     where bm.business_id = p_business_id
       and bm.user_id = (select auth.uid())
       and bm.is_active = true
       and (
         bm.role = 'admin'
         or coalesce(bm.permissions, '{}'::jsonb)
              @> jsonb_build_object(p_permission, true)
       )
  );
$$;

revoke all on function private.is_business_member(uuid) from public, anon;
revoke all on function private.has_business_scope_permission(uuid, text) from public, anon;
grant execute on function private.is_business_member(uuid) to authenticated;
grant execute on function private.has_business_scope_permission(uuid, text) to authenticated;

comment on function private.is_business_member(uuid) is
  'Returns true only when the authenticated user owns or is an active member of the requested business.';
comment on function private.has_business_scope_permission(uuid, text) is
  'Checks owner/admin status or an explicitly enabled employee permission for one business.';

commit;
