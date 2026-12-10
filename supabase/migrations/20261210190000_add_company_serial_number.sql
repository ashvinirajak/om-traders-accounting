-- Add permanent, globally unique LekhaNova company serial numbers.
-- Additive only: this does not change owner_id, memberships, RLS, or accounting rows.
-- Do not apply to production until the full multi-company migration is reviewed.

begin;

create sequence if not exists public.lekhanova_company_serial_seq
  as bigint
  increment by 1
  minvalue 1
  maxvalue 9999999
  start with 72521
  no cycle;

alter table public.businesses
  add column if not exists company_serial_no text;

do $$
declare
  v_max bigint;
  v_business_id uuid;
  v_next bigint;
begin
  if exists (
    select 1
    from public.businesses
    where company_serial_no is not null
      and company_serial_no !~ '^OMTLN[0-9]{7}$'
  ) then
    raise exception 'Existing company_serial_no contains an invalid value; resolve it before migration';
  end if;

  if exists (
    select company_serial_no
    from public.businesses
    where company_serial_no is not null
    group by company_serial_no
    having count(*) > 1
  ) then
    raise exception 'Duplicate company_serial_no values exist; resolve them before migration';
  end if;

  select greatest(coalesce(max(substring(company_serial_no from 6)::bigint), 72520), 72520)
    into v_max
  from public.businesses
  where company_serial_no ~ '^OMTLN[0-9]{7}

alter table public.businesses
  alter column company_serial_no set not null;

create unique index if not exists businesses_company_serial_no_uidx
  on public.businesses (company_serial_no);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.businesses'::regclass
      and conname = 'businesses_company_serial_no_format_check'
  ) then
    alter table public.businesses
      add constraint businesses_company_serial_no_format_check
      check (company_serial_no ~ '^OMTLN[0-9]{7}$');
  end if;
end;
$$;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.assign_lekhanova_company_serial()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  if tg_op = 'UPDATE' then
    if new.company_serial_no is distinct from old.company_serial_no then
      raise exception 'Company serial number is permanent and cannot be changed';
    end if;
    return new;
  end if;

  v_next := nextval('public.lekhanova_company_serial_seq'::regclass);
  if v_next > 9999999 then
    raise exception 'LekhaNova company serial number capacity exhausted';
  end if;

  new.company_serial_no := 'OMTLN' || lpad(v_next::text, 7, '0');
  return new;
end;
$$;

revoke all on function private.assign_lekhanova_company_serial() from public, anon, authenticated;

drop trigger if exists businesses_assign_company_serial on public.businesses;
create trigger businesses_assign_company_serial
before insert or update of company_serial_no on public.businesses
for each row
execute function private.assign_lekhanova_company_serial();

comment on column public.businesses.company_serial_no is
  'Permanent global LekhaNova company reference; not an authorization token.';

commit;
;

  perform setval('public.lekhanova_company_serial_seq'::regclass, v_max, true);

  for v_business_id in
    select id
    from public.businesses
    where company_serial_no is null
    order by created_at, id
  loop
    v_next := nextval('public.lekhanova_company_serial_seq'::regclass);
    if v_next > 9999999 then
      raise exception 'LekhaNova company serial number capacity exhausted';
    end if;

    update public.businesses
    set company_serial_no = 'OMTLN' || lpad(v_next::text, 7, '0')
    where id = v_business_id;
  end loop;
end;
$;

alter table public.businesses
  alter column company_serial_no set not null;

create unique index if not exists businesses_company_serial_no_uidx
  on public.businesses (company_serial_no);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.businesses'::regclass
      and conname = 'businesses_company_serial_no_format_check'
  ) then
    alter table public.businesses
      add constraint businesses_company_serial_no_format_check
      check (company_serial_no ~ '^OMTLN[0-9]{7}$');
  end if;
end;
$$;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.assign_lekhanova_company_serial()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  if tg_op = 'UPDATE' then
    if new.company_serial_no is distinct from old.company_serial_no then
      raise exception 'Company serial number is permanent and cannot be changed';
    end if;
    return new;
  end if;

  v_next := nextval('public.lekhanova_company_serial_seq'::regclass);
  if v_next > 9999999 then
    raise exception 'LekhaNova company serial number capacity exhausted';
  end if;

  new.company_serial_no := 'OMTLN' || lpad(v_next::text, 7, '0');
  return new;
end;
$$;

revoke all on function private.assign_lekhanova_company_serial() from public, anon, authenticated;

drop trigger if exists businesses_assign_company_serial on public.businesses;
create trigger businesses_assign_company_serial
before insert or update of company_serial_no on public.businesses
for each row
execute function private.assign_lekhanova_company_serial();

comment on column public.businesses.company_serial_no is
  'Permanent global LekhaNova company reference; not an authorization token.';

commit;
