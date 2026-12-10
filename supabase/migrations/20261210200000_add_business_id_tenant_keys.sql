-- Add business_id tenant keys and tenant-safe foreign keys without changing legacy owner_id.
-- Compatibility triggers populate business_id for old single-company clients.
-- This does NOT enable multi-company UI or replace existing RLS policies.

begin;

do $$
declare
  v_table text;
  v_missing bigint;
  v_constraint text;
begin
  foreach v_table in array array[
    'parties','products','invoices','invoice_items','transactions','stock_movements',
    'accounts','journal_entries','journal_entry_lines','accounting_vouchers',
    'accounting_voucher_lines','invoice_edit_audit','stock_adjustments',
    'payroll_employees','payroll_runs','payroll_items'
  ]
  loop
    execute format('alter table public.%I add column if not exists business_id uuid', v_table);
    execute format(
      'update public.%I t set business_id=b.id from public.businesses b where b.owner_id=t.owner_id and t.business_id is null',
      v_table
    );
    execute format('select count(*) from public.%I where business_id is null', v_table)
      into v_missing;
    if v_missing > 0 then
      raise exception 'Cannot backfill %. % rows have no matching business owner', v_table, v_missing;
    end if;

    v_constraint := v_table || '_business_id_fkey';
    if not exists (
      select 1 from pg_constraint
      where conrelid = format('public.%I', v_table)::regclass
        and conname = v_constraint
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (business_id) references public.businesses(id) on delete restrict not valid',
        v_table, v_constraint
      );
    end if;

    execute format(
      'create index if not exists %I on public.%I (business_id)',
      v_table || '_business_id_idx', v_table
    );
  end loop;
end;
$$;

create or replace function private.set_tenant_business_id_from_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
  v_business_id uuid;
begin
  if new.business_id is null then
    select count(*) into v_count
    from public.businesses
    where owner_id = new.owner_id;

    if v_count = 0 then
      raise exception 'No company exists for this legacy owner_id';
    elsif v_count > 1 then
      raise exception 'business_id is required when an owner has multiple companies';
    end if;

    select id into v_business_id
    from public.businesses
    where owner_id = new.owner_id
    order by created_at, id
    limit 1;

    new.business_id := v_business_id;
  else
    if not exists (
      select 1
      from public.businesses
      where id = new.business_id
        and owner_id = new.owner_id
    ) then
      raise exception 'business_id does not belong to the supplied legacy owner_id';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.set_tenant_business_id_from_owner() from public, anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'parties','products','invoices','invoice_items','transactions','stock_movements',
    'accounts','journal_entries','journal_entry_lines','accounting_vouchers',
    'accounting_voucher_lines','invoice_edit_audit','stock_adjustments',
    'payroll_employees','payroll_runs','payroll_items'
  ]
  loop
    execute format('drop trigger if exists set_tenant_business_id on public.%I', v_table);
    execute format(
      'create trigger set_tenant_business_id before insert or update of owner_id, business_id on public.%I for each row execute function private.set_tenant_business_id_from_owner()',
      v_table
    );
    execute format('alter table public.%I alter column business_id set not null', v_table);
    execute format('alter table public.%I validate constraint %I', v_table, v_table || '_business_id_fkey');
  end loop;
end;
$$;

-- Composite unique keys are required as targets for tenant-safe child foreign keys.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'parties','products','invoices','invoice_items','accounts','journal_entries',
    'accounting_vouchers','payroll_employees','payroll_runs'
  ]
  loop
    execute format(
      'create unique index if not exists %I on public.%I (id, business_id)',
      v_table || '_id_business_id_uidx', v_table
    );
  end loop;
end;
$$;

-- Prevent a child row from pointing to a parent in another company.
-- Preserve the original delete behavior of each existing foreign key.
do $$
declare
  v_child text;
  v_column text;
  v_parent text;
  v_constraint text;
  v_delete_action text;
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['invoice_items','invoice_id','invoices','invoice_items_invoice_business_fkey','CASCADE'],
    ['invoice_items','product_id','products','invoice_items_product_business_fkey','NO ACTION'],
    ['transactions','party_id','parties','transactions_party_business_fkey','NO ACTION'],
    ['transactions','invoice_id','invoices','transactions_invoice_business_fkey','NO ACTION'],
    ['stock_movements','product_id','products','stock_movements_product_business_fkey','NO ACTION'],
    ['stock_movements','invoice_id','invoices','stock_movements_invoice_business_fkey','NO ACTION'],
    ['stock_movements','invoice_item_id','invoice_items','stock_movements_invoice_item_business_fkey','NO ACTION'],
    ['accounting_voucher_lines','voucher_id','accounting_vouchers','voucher_lines_voucher_business_fkey','RESTRICT'],
    ['accounting_voucher_lines','account_id','accounts','voucher_lines_account_business_fkey','RESTRICT'],
    ['journal_entry_lines','journal_entry_id','journal_entries','journal_lines_entry_business_fkey','CASCADE'],
    ['journal_entry_lines','account_id','accounts','journal_lines_account_business_fkey','NO ACTION'],
    ['invoice_edit_audit','invoice_id','invoices','invoice_edit_audit_invoice_business_fkey','CASCADE'],
    ['stock_adjustments','product_id','products','stock_adjustments_product_business_fkey','NO ACTION'],
    ['payroll_items','payroll_run_id','payroll_runs','payroll_items_run_business_fkey','CASCADE'],
    ['payroll_items','payroll_employee_id','payroll_employees','payroll_items_employee_business_fkey','RESTRICT']
  ]
  loop
    v_child := v_pair[1];
    v_column := v_pair[2];
    v_parent := v_pair[3];
    v_constraint := v_pair[4];
    v_delete_action := v_pair[5];

    if not exists (
      select 1 from pg_constraint
      where conrelid = format('public.%I', v_child)::regclass
        and conname = v_constraint
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (%I, business_id) references public.%I (id, business_id) on delete %s not valid',
        v_child, v_constraint, v_column, v_parent, v_delete_action
      );
    end if;

    execute format('alter table public.%I validate constraint %I', v_child, v_constraint);
  end loop;
end;
$$;

commit;
