-- Verification for 20261210190000_add_company_serial_number.sql.
-- Run only against a disposable local PostgreSQL database after applying the migration.
-- This test inserts one temporary test company and advances the local serial sequence.

do $$
declare
  v_bad_count bigint;
  v_om_traders_serial text;
  v_test_value text;
  v_test_owner uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema='public'
      and table_name='businesses'
      and column_name='company_serial_no'
      and is_nullable='NO'
  ) then
    raise exception 'company_serial_no column is missing or nullable';
  end if;

  select count(*) into v_bad_count
  from public.businesses
  where company_serial_no !~ '^OMTLN[0-9]{7}$';
  if v_bad_count <> 0 then
    raise exception 'Invalid company serial values found: %', v_bad_count;
  end if;

  select count(*) into v_bad_count
  from (
    select company_serial_no
    from public.businesses
    group by company_serial_no
    having count(*) > 1
  ) duplicates;
  if v_bad_count <> 0 then
    raise exception 'Duplicate company serial values found: %', v_bad_count;
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname='public'
      and indexname='businesses_company_serial_no_uidx'
      and indexdef ilike '%UNIQUE%'
  ) then
    raise exception 'Unique company serial index is missing';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname='businesses_assign_company_serial'
      and not tgisinternal
  ) then
    raise exception 'Company serial trigger is missing';
  end if;

  select company_serial_no into v_om_traders_serial
  from public.businesses
  where business_name='OM TRADERS'
  order by created_at, id
  limit 1;

  if v_om_traders_serial is distinct from 'OMTLN0072521' then
    raise exception 'Expected legacy OM TRADERS serial OMTLN0072521; found %', v_om_traders_serial;
  end if;

  insert into public.businesses(owner_id, business_name)
  values (v_test_owner, 'LekhaNova Serial Test Company')
  returning company_serial_no into v_test_value;

  if v_test_value <> 'OMTLN0072522' then
    raise exception 'Expected next generated serial OMTLN0072522; found %', v_test_value;
  end if;

  begin
    update public.businesses
    set company_serial_no='OMTLN9999999'
    where business_name='OM TRADERS';
    raise exception 'Company serial immutability trigger did not block an update';
  exception
    when raise_exception then
      if sqlerrm = 'Company serial immutability trigger did not block an update' then
        raise;
      end if;
      -- Expected: the trigger rejected the attempted serial change.
  end;
end;
$$;

-- Inspect the final assignment and current next sequence value without consuming it:
select id, business_name, company_serial_no
from public.businesses
order by company_serial_no;
