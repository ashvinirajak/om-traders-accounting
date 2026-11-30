-- OM TRADERS double-entry accounting foundation
-- Run once in Supabase SQL Editor after the invoice-posting migration.
-- Existing invoices and transactions are backfilled idempotently.

create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_code text not null,
  account_name text not null,
  account_type text not null check (account_type in ('asset','liability','equity','income','expense')),
  created_at timestamptz not null default now(),
  unique(owner_id, account_code)
);

create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  narration text,
  source_type text not null check (source_type in ('invoice','transaction','opening')),
  source_id uuid not null,
  created_at timestamptz not null default now(),
  unique(owner_id, source_type, source_id)
);

create table if not exists public.journal_entry_lines (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  journal_entry_id uuid not null references public.journal_entries(id) on delete cascade,
  account_id uuid not null references public.accounts(id),
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  memo text,
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0))
);

create index if not exists journal_entries_owner_date_idx on public.journal_entries(owner_id, entry_date);
create index if not exists journal_lines_entry_idx on public.journal_entry_lines(journal_entry_id);
create index if not exists journal_lines_account_idx on public.journal_entry_lines(account_id);

alter table public.accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_entry_lines enable row level security;

drop policy if exists accounts_owner_all on public.accounts;
create policy accounts_owner_all on public.accounts for all to authenticated
using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists journal_entries_owner_all on public.journal_entries;
create policy journal_entries_owner_all on public.journal_entries for all to authenticated
using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists journal_lines_owner_all on public.journal_entry_lines;
create policy journal_lines_owner_all on public.journal_entry_lines for all to authenticated
using (owner_id = auth.uid()) with check (owner_id = auth.uid());

grant select on public.accounts, public.journal_entries, public.journal_entry_lines to authenticated;

-- Reusable chart seeder for existing and future businesses.
create or replace function public.seed_om_chart(p_owner_id uuid)
returns void
language sql
security definer
set search_path = public
as $seed$
  insert into public.accounts(owner_id,account_code,account_name,account_type)
  values
    (p_owner_id,'1000','Cash','asset'),
    (p_owner_id,'1010','Bank','asset'),
    (p_owner_id,'1100','Accounts Receivable','asset'),
    (p_owner_id,'1200','Inventory','asset'),
    (p_owner_id,'1300','Input GST','asset'),
    (p_owner_id,'2000','Accounts Payable','liability'),
    (p_owner_id,'2100','Output GST','liability'),
    (p_owner_id,'3000','Owner Capital','equity'),
    (p_owner_id,'4000','Sales','income'),
    (p_owner_id,'5000','Cost of Goods Sold','expense'),
    (p_owner_id,'6000','Operating Expenses','expense'),
    (p_owner_id,'7000','Other Income','income')
  on conflict(owner_id,account_code) do nothing;
$seed$;

create or replace function public.om_seed_chart_on_business()
returns trigger
language plpgsql
security definer
set search_path = public
as $seed_trigger$
begin
  perform public.seed_om_chart(new.owner_id);
  return new;
end;
$seed_trigger$;

drop trigger if exists om_seed_chart_after_business_insert on public.businesses;
create trigger om_seed_chart_after_business_insert
after insert on public.businesses
for each row execute function public.om_seed_chart_on_business();

-- Seed the minimum chart of accounts for every existing tenant.
insert into public.accounts(owner_id, account_code, account_name, account_type)
select owners.owner_id, seed.code, seed.name, seed.kind
from (
  select owner_id from public.businesses
  union select owner_id from public.parties
  union select owner_id from public.invoices
  union select owner_id from public.transactions
) owners
cross join (values
 ('1000','Cash','asset'),
 ('1010','Bank','asset'),
 ('1100','Accounts Receivable','asset'),
 ('1200','Inventory','asset'),
 ('1300','Input GST','asset'),
 ('2000','Accounts Payable','liability'),
 ('2100','Output GST','liability'),
 ('3000','Owner Capital','equity'),
 ('4000','Sales','income'),
 ('5000','Cost of Goods Sold','expense'),
 ('6000','Operating Expenses','expense'),
 ('7000','Other Income','income')
) as seed(code,name,kind)
on conflict(owner_id, account_code) do nothing;

-- Internal helper: create one balanced journal from a posted invoice.
create or replace function public.write_om_invoice_journal(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.invoices%rowtype;
  v_entry uuid;
  v_ar uuid; v_ap uuid; v_inventory uuid; v_input_gst uuid; v_output_gst uuid;
  v_sales uuid; v_cogs uuid;
  v_base numeric(14,2); v_tax numeric(14,2); v_total numeric(14,2);
  v_cost numeric(14,2) := 0;
  v_line record;
begin
  select * into v_inv from public.invoices where id=p_invoice_id and status='posted';
  if not found then return; end if;

  insert into public.journal_entries(owner_id,entry_date,narration,source_type,source_id)
  values(v_inv.owner_id,v_inv.invoice_date,'Auto journal for invoice '||v_inv.invoice_no,'invoice',v_inv.id)
  on conflict(owner_id,source_type,source_id) do nothing
  returning id into v_entry;
  if v_entry is null then return; end if;

  select id into v_ar from public.accounts where owner_id=v_inv.owner_id and account_code='1100';
  select id into v_ap from public.accounts where owner_id=v_inv.owner_id and account_code='2000';
  select id into v_inventory from public.accounts where owner_id=v_inv.owner_id and account_code='1200';
  select id into v_input_gst from public.accounts where owner_id=v_inv.owner_id and account_code='1300';
  select id into v_output_gst from public.accounts where owner_id=v_inv.owner_id and account_code='2100';
  select id into v_sales from public.accounts where owner_id=v_inv.owner_id and account_code='4000';
  select id into v_cogs from public.accounts where owner_id=v_inv.owner_id and account_code='5000';

  v_base := greatest(0,round(coalesce(v_inv.subtotal,0)-coalesce(v_inv.discount,0),2));
  v_tax := round(coalesce(v_inv.tax_amount,0),2);
  v_total := round(coalesce(v_inv.total_amount,0),2);

  if v_inv.invoice_type='sale' then
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
    values(v_inv.owner_id,v_entry,v_ar,v_total,'Customer receivable');
    if v_base>0 then
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
      values(v_inv.owner_id,v_entry,v_sales,v_base,'Sales revenue');
    end if;
    if v_tax>0 then
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
      values(v_inv.owner_id,v_entry,v_output_gst,v_tax,'Output GST');
    end if;
    -- Cost is estimated from the product's current purchase_rate at posting time.
    for v_line in
      select ii.quantity,
        coalesce(
          (select sum(pi.quantity*pi.rate)/nullif(sum(pi.quantity),0)
           from public.invoice_items pi
           join public.invoices pinv on pinv.id=pi.invoice_id
           where pi.product_id=ii.product_id and pinv.owner_id=v_inv.owner_id
             and pinv.invoice_type='purchase' and pinv.status='posted'
             and (pinv.invoice_date < v_inv.invoice_date or
                  (pinv.invoice_date = v_inv.invoice_date and pinv.created_at <= v_inv.created_at))),
          p.purchase_rate,0
        ) as cost_rate
      from public.invoice_items ii join public.products p on p.id=ii.product_id
      where ii.invoice_id=v_inv.id
    loop
      v_cost := v_cost + round(v_line.quantity*v_line.cost_rate,2);
    end loop;
    if v_cost>0 then
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
      values(v_inv.owner_id,v_entry,v_cogs,v_cost,'Estimated cost of goods sold');
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
      values(v_inv.owner_id,v_entry,v_inventory,v_cost,'Inventory issued at purchase-rate estimate');
    end if;
  else
    if v_base>0 then
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
      values(v_inv.owner_id,v_entry,v_inventory,v_base,'Inventory purchase');
    end if;
    if v_tax>0 then
      insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
      values(v_inv.owner_id,v_entry,v_input_gst,v_tax,'Input GST');
    end if;
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
    values(v_inv.owner_id,v_entry,v_ap,v_total,'Supplier payable');
  end if;

  -- Any rounding/adjustment difference is posted to Other Income for sales,
  -- or Operating Expenses for purchases, so every journal balances.
  if v_inv.invoice_type='sale' and abs(v_total-v_base-v_tax)>0.009 then
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
    select v_inv.owner_id,v_entry,id,round(v_total-v_base-v_tax,2),'Invoice adjustment'
    from public.accounts where owner_id=v_inv.owner_id and account_code='7000';
  elsif v_inv.invoice_type='purchase' and abs(v_total-v_base-v_tax)>0.009 then
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
    select v_inv.owner_id,v_entry,id,round(v_total-v_base-v_tax,2),'Invoice adjustment'
    from public.accounts where owner_id=v_inv.owner_id and account_code='6000';
  end if;
end;
$$;

-- Invoice posting status transition automatically writes its journal in the same transaction.
create or replace function public.om_invoice_posted_journal_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status is distinct from new.status and new.status='posted' then
    perform public.write_om_invoice_journal(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists om_invoice_journal_after_post on public.invoices;
create trigger om_invoice_journal_after_post
after update of status on public.invoices
for each row execute function public.om_invoice_posted_journal_trigger();

-- Existing posted invoices: idempotent backfill.
do $$
declare r record;
begin
  for r in select id from public.invoices where status='posted' loop
    perform public.write_om_invoice_journal(r.id);
  end loop;
end $$;

-- Create a balanced journal for each existing receipt/payment.
create or replace function public.write_om_transaction_journal(p_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.transactions%rowtype;
  v_entry uuid;
  v_party_account uuid;
  v_cash_account uuid;
begin
  select * into v_tx from public.transactions where id=p_transaction_id;
  if not found then return; end if;

  insert into public.journal_entries(owner_id,entry_date,narration,source_type,source_id)
  values(v_tx.owner_id,v_tx.transaction_date,initcap(v_tx.transaction_type)||' - '||coalesce(v_tx.reference_no,'Party settlement'),'transaction',v_tx.id)
  on conflict(owner_id,source_type,source_id) do nothing
  returning id into v_entry;
  if v_entry is null then return; end if;

  if v_tx.transaction_type='receipt' then
    select id into v_party_account from public.accounts where owner_id=v_tx.owner_id and account_code='1100';
  else
    select id into v_party_account from public.accounts where owner_id=v_tx.owner_id and account_code='2000';
  end if;
  if lower(coalesce(v_tx.payment_mode,'cash')) in ('upi','bank transfer','cheque') then
    select id into v_cash_account from public.accounts where owner_id=v_tx.owner_id and account_code='1010';
  else
    select id into v_cash_account from public.accounts where owner_id=v_tx.owner_id and account_code='1000';
  end if;

  if v_tx.transaction_type='receipt' then
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
    values(v_tx.owner_id,v_entry,v_cash_account,v_tx.amount,'Money received');
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
    values(v_tx.owner_id,v_entry,v_party_account,v_tx.amount,'Customer receipt');
  else
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,memo)
    values(v_tx.owner_id,v_entry,v_party_account,v_tx.amount,'Supplier payment');
    insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,credit,memo)
    values(v_tx.owner_id,v_entry,v_cash_account,v_tx.amount,'Money paid');
  end if;
end;
$$;

create or replace function public.om_transaction_journal_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.write_om_transaction_journal(new.id);
  return new;
end;
$$;

drop trigger if exists om_transaction_journal_after_insert on public.transactions;
create trigger om_transaction_journal_after_insert
after insert on public.transactions
for each row execute function public.om_transaction_journal_trigger();

do $$
declare r record;
begin
  for r in select id from public.transactions loop
    perform public.write_om_transaction_journal(r.id);
  end loop;
end $$;

revoke all on function public.seed_om_chart(uuid) from public;
revoke all on function public.om_seed_chart_on_business() from public;
revoke all on function public.write_om_invoice_journal(uuid) from public;
revoke all on function public.write_om_transaction_journal(uuid) from public;
revoke all on function public.om_invoice_posted_journal_trigger() from public;
revoke all on function public.om_transaction_journal_trigger() from public;

-- Read-only report RPC: trial balance, P&L and balance sheet from journal lines.
create or replace function public.get_om_financial_reports()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_tb jsonb;
  v_pnl jsonb;
  v_bs jsonb;
  v_debits numeric(14,2);
  v_credits numeric(14,2);
  v_profit numeric(14,2);
begin
  if v_owner is null then raise exception 'Authentication required'; end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb),
         coalesce(sum(x.debit),0),coalesce(sum(x.credit),0)
  into v_tb,v_debits,v_credits
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(l.debit),0),2) as debit,
      round(coalesce(sum(l.credit),0),2) as credit,
      round(coalesce(sum(l.debit-l.credit),0),2) as net_debit
    from public.accounts a
    left join public.journal_entry_lines l on l.account_id=a.id and l.owner_id=v_owner
    where a.owner_id=v_owner
    group by a.id,a.account_code,a.account_name,a.account_type
  ) x;

  select coalesce(sum(case when a.account_type='income' then l.credit-l.debit
                           when a.account_type='expense' then l.debit-l.credit else 0 end),0)
  into v_profit
  from public.accounts a
  join public.journal_entry_lines l on l.account_id=a.id and l.owner_id=v_owner
  where a.owner_id=v_owner and a.account_type in ('income','expense');

  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb)
  into v_pnl
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(case when a.account_type='income' then l.credit-l.debit
                              else l.debit-l.credit end),0),2) as amount
    from public.accounts a
    left join public.journal_entry_lines l on l.account_id=a.id and l.owner_id=v_owner
    where a.owner_id=v_owner and a.account_type in ('income','expense')
    group by a.id,a.account_code,a.account_name,a.account_type
  ) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb)
  into v_bs
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(case
        when a.account_type='asset' then l.debit-l.credit
        when a.account_type in ('liability','equity') then l.credit-l.debit
        else 0 end),0),2) as amount
    from public.accounts a
    left join public.journal_entry_lines l on l.account_id=a.id and l.owner_id=v_owner
    where a.owner_id=v_owner and a.account_type in ('asset','liability','equity')
    group by a.id,a.account_code,a.account_name,a.account_type
  ) x;

  if abs(v_profit)>0.005 then
    v_bs := v_bs || jsonb_build_array(jsonb_build_object(
      'account_code','3900','account_name','Current Period Profit',
      'account_type','equity','amount',round(v_profit,2)
    ));
  end if;

  return jsonb_build_object(
    'trial_balance',v_tb,
    'profit_and_loss',v_pnl,
    'balance_sheet',v_bs,
    'totals',jsonb_build_object('debits',round(v_debits,2),'credits',round(v_credits,2),'net_profit',round(v_profit,2)),
    'is_balanced',abs(v_debits-v_credits)<0.01
  );
end;
$$;

grant execute on function public.get_om_financial_reports() to authenticated;
