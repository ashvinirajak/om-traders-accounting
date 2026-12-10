-- Minimal disposable PostgreSQL schema for the company serial migration test.
-- This is not a production schema dump and contains no user or business data.

do $$
begin
  if not exists (select 1 from pg_roles where rolname='anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then
    create role authenticated nologin;
  end if;
end;
$$;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique,
  business_name text not null,
  created_at timestamptz not null default now()
);

insert into public.businesses(id, owner_id, business_name, created_at)
values (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  'OM TRADERS',
  '2026-01-01T00:00:00Z'
);
