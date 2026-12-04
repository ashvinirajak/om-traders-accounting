-- Multi-company foundation: add an explicit business scope without changing existing access yet.
-- Existing records are assigned to the current business for their owner.
-- This migration is additive and intentionally leaves business_id nullable until
-- all application write paths and RLS policies have been migrated.
--
-- IMPORTANT: Some accounting tables may not carry owner_id directly. Add the
-- scope column to every existing target table, but only backfill where owner_id
-- is present. This keeps the migration compatible with normalized child tables.

begin;

do $$
declare
  v_table_name text;
  table_oid regclass;
  has_owner_id boolean;
begin
  foreach v_table_name in array array[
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
    table_oid := to_regclass(format('public.%I', v_table_name));
    if table_oid is not null then
      execute format('alter table %s add column if not exists business_id uuid', table_oid);

      select exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and information_schema.columns.table_name = v_table_name
          and column_name = 'owner_id'
      ) into has_owner_id;

      if has_owner_id then
        execute format(
          'update %s as row_data
             set business_id = b.id
            from public.businesses as b
           where row_data.business_id is null
             and row_data.owner_id = b.owner_id',
          table_oid
        );
      end if;

      execute format(
        'create index if not exists %I on %s (business_id)',
        v_table_name || '_business_id_idx',
        table_oid
      );

      if not exists (
        select 1
          from pg_constraint
         where conname = v_table_name || '_business_id_fkey'
           and conrelid = table_oid
      ) then
        execute format(
          'alter table %s add constraint %I
             foreign key (business_id) references public.businesses(id)
             on delete restrict',
          table_oid,
          v_table_name || '_business_id_fkey'
        );
      end if;
    end if;
  end loop;
end $$;

commit;
