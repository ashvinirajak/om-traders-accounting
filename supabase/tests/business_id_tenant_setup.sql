-- Disposable fixture for the business_id tenant migration. No production data.
do $$
begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end;
$$;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique,
  business_name text not null,
  created_at timestamptz not null default now()
);

insert into public.businesses(id, owner_id, business_name, created_at)
values ('11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
        'OM TRADERS', '2026-01-01T00:00:00Z');

create table public.parties(id uuid primary key, owner_id uuid not null, name text);
create table public.products(id uuid primary key, owner_id uuid not null, name text);
create table public.invoices(id uuid primary key, owner_id uuid not null, party_id uuid);
create table public.invoice_items(id uuid primary key, owner_id uuid not null, invoice_id uuid, product_id uuid);
create table public.transactions(id uuid primary key, owner_id uuid not null, party_id uuid, invoice_id uuid);
create table public.stock_movements(id uuid primary key, owner_id uuid not null, product_id uuid, invoice_id uuid, invoice_item_id uuid);
create table public.accounts(id uuid primary key, owner_id uuid not null);
create table public.journal_entries(id uuid primary key, owner_id uuid not null);
create table public.journal_entry_lines(id uuid primary key, owner_id uuid not null, journal_entry_id uuid, account_id uuid);
create table public.accounting_vouchers(id uuid primary key, owner_id uuid not null);
create table public.accounting_voucher_lines(id uuid primary key, owner_id uuid not null, voucher_id uuid, account_id uuid);
create table public.invoice_edit_audit(id uuid primary key, owner_id uuid not null, invoice_id uuid);
create table public.stock_adjustments(id uuid primary key, owner_id uuid not null, product_id uuid);
create table public.payroll_employees(id uuid primary key, owner_id uuid not null);
create table public.payroll_runs(id uuid primary key, owner_id uuid not null);
create table public.payroll_items(id uuid primary key, owner_id uuid not null, payroll_run_id uuid, payroll_employee_id uuid);

-- One consistent legacy business dataset.
insert into public.parties values ('30000000-0000-4000-8000-000000000001','22222222-2222-4222-8222-222222222222','Test Party');
insert into public.products values ('30000000-0000-4000-8000-000000000002','22222222-2222-4222-8222-222222222222','Test Product');
insert into public.invoices values ('30000000-0000-4000-8000-000000000003','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000001');
insert into public.invoice_items values ('30000000-0000-4000-8000-000000000004','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000002');
insert into public.transactions values ('30000000-0000-4000-8000-000000000005','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000003');
insert into public.stock_movements values ('30000000-0000-4000-8000-000000000006','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000004');
insert into public.accounts values ('30000000-0000-4000-8000-000000000007','22222222-2222-4222-8222-222222222222');
insert into public.journal_entries values ('30000000-0000-4000-8000-000000000008','22222222-2222-4222-8222-222222222222');
insert into public.journal_entry_lines values ('30000000-0000-4000-8000-000000000009','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000008','30000000-0000-4000-8000-000000000007');
insert into public.accounting_vouchers values ('30000000-0000-4000-8000-000000000010','22222222-2222-4222-8222-222222222222');
insert into public.accounting_voucher_lines values ('30000000-0000-4000-8000-000000000011','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000010','30000000-0000-4000-8000-000000000007');
insert into public.invoice_edit_audit values ('30000000-0000-4000-8000-000000000012','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000003');
insert into public.stock_adjustments values ('30000000-0000-4000-8000-000000000013','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000002');
insert into public.payroll_employees values ('30000000-0000-4000-8000-000000000014','22222222-2222-4222-8222-222222222222');
insert into public.payroll_runs values ('30000000-0000-4000-8000-000000000015','22222222-2222-4222-8222-222222222222');
insert into public.payroll_items values ('30000000-0000-4000-8000-000000000016','22222222-2222-4222-8222-222222222222','30000000-0000-4000-8000-000000000015','30000000-0000-4000-8000-000000000014');
