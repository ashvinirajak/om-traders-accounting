-- Multi-company foundation: add an explicit business scope without changing existing access yet.
-- Existing records are assigned to the current business for their owner.
-- This migration is additive and intentionally leaves business_id nullable until
-- all application write paths and RLS policies have been migrated.

begin;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'business_members',
    'parties',
    'products',
    'invoices',
    'invoice_items',
    'transactions',
    'accounts',
    'journal_entries',
    'journal_entry_lines',
    'accounting_vouchers',
    'accounting_voucher_lines',
    'stock_movements'
  ]
  loop
    if to_regclass(format('public.%I', table_name)) is not null then
      execute format('alter table public.%I add column if not exists business_id uuid', table_name);
      execute format(
        'update public.%I as row_data set business_id = b.id from public.businesses as b where row_data.business_id is null and row_data.owner_id = b.owner_id',
        table_name
      );
      execute format(
        'create index if not exists %I on public.%I (business_id)',
        table_name || '_business_id_idx',
        table_name
      );
      if not exists (
        select 1 from pg_constraint
        where conname = table_name || '_business_id_fkey'
          and conrelid = to_regclass(format('public.%I', table_name))
      ) then
        execute format(
          'alter table public.%I add constraint %I foreign key (business_id) references public.businesses(id) on delete restrict',
          table_name,
          table_name || '_business_id_fkey'
        );
      end if;
    end if;
  end loop;
end $$;

commit;
