-- Run only against the disposable fixture after both tenant migrations.
do $$
declare
  v_table text;
  v_missing bigint;
  v_business uuid := '11111111-1111-4111-8111-111111111111';
  v_owner uuid := '22222222-2222-4222-8222-222222222222';
  v_second_business uuid;
  v_test_party uuid := '40000000-0000-4000-8000-000000000001';
  v_second_invoice uuid := '40000000-0000-4000-8000-000000000002';
  v_cross_item uuid := '40000000-0000-4000-8000-000000000003';
  v_rejected boolean := false;
begin
  foreach v_table in array array[
    'parties','products','invoices','invoice_items','transactions','stock_movements',
    'accounts','journal_entries','journal_entry_lines','accounting_vouchers',
    'accounting_voucher_lines','invoice_edit_audit','stock_adjustments',
    'payroll_employees','payroll_runs','payroll_items'
  ]
  loop
    execute format('select count(*) from public.%I where business_id is null or business_id <> $1',v_table)
      into v_missing using v_business;
    if v_missing > 0 then
      raise exception 'Backfill failed for %: % rows have wrong business_id',v_table,v_missing;
    end if;
  end loop;

  -- Legacy app insert works while an owner still has exactly one company.
  insert into public.parties(id,owner_id,name)
  values (v_test_party,v_owner,'Compatibility Trigger Test');
  if (select business_id from public.parties where id=v_test_party) <> v_business then
    raise exception 'Compatibility trigger failed to fill business_id';
  end if;

  -- Simulate the future state after the owner_id uniqueness restriction is removed.
  alter table public.businesses drop constraint businesses_owner_id_key;
  insert into public.businesses(owner_id,business_name)
  values (v_owner,'Second Test Company')
  returning id into v_second_business;

  begin
    insert into public.parties(id,owner_id,name)
    values ('40000000-0000-4000-8000-000000000004',v_owner,'Ambiguous Legacy Insert');
  exception
    when raise_exception then
      if sqlerrm = 'business_id is required when an owner has multiple companies' then
        v_rejected := true;
      else
        raise;
      end if;
  end;
  if not v_rejected then
    raise exception 'Ambiguous legacy insert was not rejected';
  end if;

  insert into public.parties(id,owner_id,business_id,name)
  values ('40000000-0000-4000-8000-000000000005',v_owner,v_second_business,'Second Company Party');

  insert into public.invoices(id,owner_id,business_id)
  values (v_second_invoice,v_owner,v_second_business);

  v_rejected := false;
  begin
    insert into public.invoice_items(id,owner_id,business_id,invoice_id,product_id)
    values (v_cross_item,v_owner,v_second_business,
      '30000000-0000-4000-8000-000000000003',
      '30000000-0000-4000-8000-000000000002');
  exception
    when foreign_key_violation then
      v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'Cross-company invoice item reference was not rejected';
  end if;
end;
$$;

select 'business_id backfill and tenant FK checks passed' as result;
