-- Verify copied memberships, company isolation, and module permissions.
do $$$
declare
  v_company_one uuid := '20000000-0000-4000-8000-000000000001';
  v_company_two uuid := '20000000-0000-4000-8000-000000000002';
  v_owner_one uuid := '10000000-0000-4000-8000-000000000001';
  v_employee_one uuid := '10000000-0000-4000-8000-000000000002';
  v_count integer;
begin
  select count(*) into v_count from public.company_memberships
    where business_id=v_company_one;
  if v_count <> 3 then raise exception 'Company one should have owner + copied admin + employee; got %',v_count; end if;

  perform set_config('request.jwt.claim.sub',v_owner_one::text,true);
  if not private.has_company_permission(v_company_one,'reports') then
    raise exception 'Owner must have all company permissions';
  end if;
  if private.has_company_permission(v_company_two,'sales') then
    raise exception 'Owner of company one must not access company two';
  end if;

  perform set_config('request.jwt.claim.sub',v_employee_one::text,true);
  if not private.has_company_permission(v_company_one,'sales') then
    raise exception 'Employee sales permission was not copied';
  end if;
  if private.has_company_permission(v_company_one,'reports') then
    raise exception 'Employee reports permission must remain disabled';
  end if;
  if private.has_company_permission(v_company_two,'reports') then
    raise exception 'Employee must not access another company';
  end if;

  update public.company_memberships set is_active=false
    where business_id=v_company_one and user_id=v_employee_one;
  if private.has_company_permission(v_company_one,'sales') then
    raise exception 'Inactive employee must have no permissions';
  end if;
end;
$$;

-- Exercise actual RLS as an authenticated owner: sees all members of own company,
-- but no membership rows from another company.
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
set role authenticated;
do $$
declare v_count integer;
begin
  select count(*) into v_count from public.company_memberships;
  if v_count <> 3 then
    raise exception 'Owner RLS should expose exactly three company-one memberships; got %',v_count;
  end if;
end;
$$;
reset role;

-- Admin may manage employees, but cannot grant admin privileges or alter admins.
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000005';
set role authenticated;
insert into public.company_memberships
  (business_id,user_id,role,permissions,email,is_active)
values
  ('20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000004',
   'employee','{"sales":true}'::jsonb,'employee-two@example.test',true)
on conflict (business_id,user_id) do nothing;
do $$
declare v_count integer;
begin
  begin
    insert into public.company_memberships
      (business_id,user_id,role,permissions,email,is_active)
    values
      ('20000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000003',
       'admin','{}'::jsonb,'second-admin@example.test',true);
    raise exception 'Admin must not be able to grant admin role';
  exception
    when insufficient_privilege then
      null; -- Expected: RLS rejects an admin-role grant by an admin.
  end;
end;
$$;
reset role;

select 'company membership migration and permission checks passed' as result;
