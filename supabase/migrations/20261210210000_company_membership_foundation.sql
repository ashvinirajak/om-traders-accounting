-- Additive company-scoped membership foundation.
-- Keeps legacy business_members and owner_id-based RLS untouched.
-- Do not apply to production until the full multi-company app/RLS cutover is approved.

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists public.company_memberships (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'employee')),
  permissions jsonb not null default '{}'::jsonb
    check (jsonb_typeof(permissions) = 'object'),
  email text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint company_memberships_business_user_key unique (business_id, user_id)
);

create index if not exists company_memberships_user_active_idx
  on public.company_memberships(user_id, is_active);
create index if not exists company_memberships_business_active_idx
  on public.company_memberships(business_id, is_active);

-- Owners receive an immutable owner-role membership. Seed first so legacy
-- business_members rows cannot downgrade an owner to admin/employee.
insert into public.company_memberships
  (business_id, user_id, role, permissions, email, is_active)
select b.id, b.owner_id, 'owner',
  '{"sales":true,"purchase":true,"stock":true,"parties":true,"vouchers":true,"reports":true}'::jsonb,
  u.email, true
from public.businesses b
left join auth.users u on u.id = b.owner_id
on conflict (business_id, user_id) do nothing;

-- Copy legacy employee/admin access without deleting or changing old rows.
insert into public.company_memberships
  (business_id, user_id, role, permissions, email, is_active)
select b.id, bm.user_id,
  case when bm.role = 'admin' then 'admin' else 'employee' end,
  coalesce(bm.permissions, '{}'::jsonb),
  coalesce(bm.email, u.email),
  coalesce(bm.is_active, true)
from public.business_members bm
join public.businesses b on b.owner_id = bm.owner_id
left join auth.users u on u.id = bm.user_id
where bm.user_id <> b.owner_id
on conflict (business_id, user_id) do nothing;

create or replace function private.is_company_admin(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.company_memberships cm
    where cm.business_id = p_business_id
      and cm.user_id = (select auth.uid())
      and cm.is_active is true
      and cm.role in ('owner', 'admin')
  );
$function$;

create or replace function private.is_company_owner(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.company_memberships cm
    where cm.business_id = p_business_id
      and cm.user_id = (select auth.uid())
      and cm.is_active is true
      and cm.role = 'owner'
  );
$function$;

create or replace function private.has_company_permission(
  p_business_id uuid,
  p_permission_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.company_memberships cm
    where cm.business_id = p_business_id
      and cm.user_id = (select auth.uid())
      and cm.is_active is true
      and (
        cm.role in ('owner', 'admin')
        or p_permission_key is null
        or cm.permissions -> p_permission_key = 'true'::jsonb
      )
  );
$function$;

revoke all on function private.is_company_admin(uuid) from public, anon, authenticated;
revoke all on function private.is_company_owner(uuid) from public, anon, authenticated;
revoke all on function private.has_company_permission(uuid, text) from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.is_company_admin(uuid) to authenticated;
grant execute on function private.is_company_owner(uuid) to authenticated;
grant execute on function private.has_company_permission(uuid, text) to authenticated;

alter table public.company_memberships enable row level security;

grant select, insert, update, delete on public.company_memberships to authenticated;

drop policy if exists company_memberships_read_self_or_admin on public.company_memberships;
create policy company_memberships_read_self_or_admin
on public.company_memberships
for select to authenticated
using (
  user_id = (select auth.uid())
  or private.is_company_admin(business_id)
);

drop policy if exists company_memberships_admin_insert on public.company_memberships;
create policy company_memberships_admin_insert
on public.company_memberships
for insert to authenticated
with check (
  role in ('admin', 'employee')
  and (
    private.is_company_owner(business_id)
    or (
      role = 'employee'
      and private.is_company_admin(business_id)
    )
  )
);

drop policy if exists company_memberships_admin_update on public.company_memberships;
create policy company_memberships_admin_update
on public.company_memberships
for update to authenticated
using (
  role <> 'owner'
  and (
    private.is_company_owner(business_id)
    or (role = 'employee' and private.is_company_admin(business_id))
  )
)
with check (
  role <> 'owner'
  and (
    private.is_company_owner(business_id)
    or (
      role = 'employee'
      and private.is_company_admin(business_id)
    )
  )
);

drop policy if exists company_memberships_admin_delete on public.company_memberships;
create policy company_memberships_admin_delete
on public.company_memberships
for delete to authenticated
using (
  role <> 'owner'
  and (
    private.is_company_owner(business_id)
    or (role = 'employee' and private.is_company_admin(business_id))
  )
);

comment on table public.company_memberships is
  'Company-scoped access membership. Legacy business_members remains during the compatibility period.';

commit;
