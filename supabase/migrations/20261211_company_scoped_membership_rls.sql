-- Company-scoped business profile and membership policies.
-- Replaces owner_id-wide membership access with business_id-specific checks.

begin;

create or replace function private.can_manage_business_members(
  p_business_id uuid,
  p_owner_id uuid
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
       and b.owner_id = p_owner_id
       and (
         b.owner_id = (select auth.uid())
         or exists (
           select 1
             from public.business_members bm
            where bm.business_id = p_business_id
              and bm.owner_id = p_owner_id
              and bm.user_id = (select auth.uid())
              and bm.is_active = true
              and bm.role = 'admin'
         )
       )
  );
$$;

revoke all on function private.can_manage_business_members(uuid, uuid) from public, anon;
grant execute on function private.can_manage_business_members(uuid, uuid) to authenticated;

-- Employees may read only the business profile they actively belong to.
drop policy if exists business_members_business_profile_read on public.businesses;
-- Owners retain the existing owner-wide SELECT/ALL policy for their companies.
drop policy if exists businesses_company_member_read on public.businesses;
create policy businesses_company_member_read on public.businesses
for select to authenticated
using ((select private.is_business_member(id)));

-- Remove policies that used owner_id alone, which is ambiguous once one owner
-- can have multiple businesses and one employee can join multiple businesses.
drop policy if exists admin_add_members on public.business_members;
drop policy if exists admin_remove_members on public.business_members;
drop policy if exists admin_update_members on public.business_members;
drop policy if exists business_members_self_or_owner_read on public.business_members;
drop policy if exists members_read_own_business on public.business_members;

create policy business_members_company_read on public.business_members
for select to authenticated
using (
  user_id = (select auth.uid())
  or (select private.can_manage_business_members(business_id, owner_id))
);

create policy business_members_company_insert on public.business_members
for insert to authenticated
with check ((select private.can_manage_business_members(business_id, owner_id)));

create policy business_members_company_update on public.business_members
for update to authenticated
using ((select private.can_manage_business_members(business_id, owner_id)))
with check ((select private.can_manage_business_members(business_id, owner_id)));

create policy business_members_company_delete on public.business_members
for delete to authenticated
using ((select private.can_manage_business_members(business_id, owner_id)));

commit;
