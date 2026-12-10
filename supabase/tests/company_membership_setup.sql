-- Disposable PostgreSQL fixture for company membership foundation tests.
do $$
begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end;
$$;

create schema if not exists auth;
create table auth.users (id uuid primary key, email text);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.businesses (
  id uuid primary key,
  owner_id uuid not null,
  business_name text not null
);
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  user_id uuid not null,
  role text not null default 'employee',
  permissions jsonb not null default '{}'::jsonb,
  email text,
  is_active boolean not null default true
);

insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000001','owner-one@example.test'),
 ('10000000-0000-4000-8000-000000000002','employee-one@example.test'),
 ('10000000-0000-4000-8000-000000000003','owner-two@example.test'),
 ('10000000-0000-4000-8000-000000000004','employee-two@example.test'),
 ('10000000-0000-4000-8000-000000000005','admin-one@example.test');

insert into public.businesses(id,owner_id,business_name) values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','OM TRADERS'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003','SECOND COMPANY');

insert into public.business_members(owner_id,user_id,role,permissions,email,is_active) values
 ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','employee',
  '{"sales":true,"purchase":false,"stock":false,"parties":true,"vouchers":false,"reports":false}'::jsonb,
  'employee-one@example.test',true),
 ('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000004','employee',
  '{"sales":false,"reports":true}'::jsonb,'employee-two@example.test',true),
 ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000005','admin',
  '{"sales":true,"reports":true}'::jsonb,'admin-one@example.test',true);
