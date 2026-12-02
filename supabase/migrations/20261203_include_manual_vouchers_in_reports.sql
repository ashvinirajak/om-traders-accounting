-- OM TRADERS: include standalone accounting vouchers in financial reports.
-- Legacy invoice/transaction journals remain the source for those workflows;
-- this UNION adds only the separate manual voucher lines and does not repost them.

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

  with all_lines as (
    select l.owner_id,l.account_id,l.debit,l.credit
    from public.journal_entry_lines l
    where l.owner_id=v_owner
    union all
    select l.owner_id,l.account_id,l.debit,l.credit
    from public.accounting_voucher_lines l
    join public.accounting_vouchers v
      on v.id=l.voucher_id and v.owner_id=l.owner_id
    where l.owner_id=v_owner and v.status='posted'
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb),
         coalesce(sum(x.debit),0),coalesce(sum(x.credit),0)
  into v_tb,v_debits,v_credits
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(l.debit),0),2) as debit,
      round(coalesce(sum(l.credit),0),2) as credit,
      round(coalesce(sum(l.debit-l.credit),0),2) as net_debit
    from public.accounts a
    left join all_lines l on l.account_id=a.id and l.owner_id=v_owner
    where a.owner_id=v_owner
    group by a.id,a.account_code,a.account_name,a.account_type
  ) x;

  with all_lines as (
    select l.owner_id,l.account_id,l.debit,l.credit from public.journal_entry_lines l where l.owner_id=v_owner
    union all
    select l.owner_id,l.account_id,l.debit,l.credit
    from public.accounting_voucher_lines l
    join public.accounting_vouchers v on v.id=l.voucher_id and v.owner_id=l.owner_id
    where l.owner_id=v_owner and v.status='posted'
  )
  select coalesce(sum(case when a.account_type='income' then l.credit-l.debit
                           when a.account_type='expense' then l.debit-l.credit else 0 end),0)
  into v_profit
  from public.accounts a
  join all_lines l on l.account_id=a.id and l.owner_id=v_owner
  where a.owner_id=v_owner and a.account_type in ('income','expense');

  with all_lines as (
    select l.owner_id,l.account_id,l.debit,l.credit from public.journal_entry_lines l where l.owner_id=v_owner
    union all
    select l.owner_id,l.account_id,l.debit,l.credit
    from public.accounting_voucher_lines l
    join public.accounting_vouchers v on v.id=l.voucher_id and v.owner_id=l.owner_id
    where l.owner_id=v_owner and v.status='posted'
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb)
  into v_pnl
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(case when a.account_type='income' then l.credit-l.debit
                              else l.debit-l.credit end),0),2) as amount
    from public.accounts a
    left join all_lines l on l.account_id=a.id and l.owner_id=v_owner
    where a.owner_id=v_owner and a.account_type in ('income','expense')
    group by a.id,a.account_code,a.account_name,a.account_type
  ) x;

  with all_lines as (
    select l.owner_id,l.account_id,l.debit,l.credit from public.journal_entry_lines l where l.owner_id=v_owner
    union all
    select l.owner_id,l.account_id,l.debit,l.credit
    from public.accounting_voucher_lines l
    join public.accounting_vouchers v on v.id=l.voucher_id and v.owner_id=l.owner_id
    where l.owner_id=v_owner and v.status='posted'
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code),'[]'::jsonb)
  into v_bs
  from (
    select a.account_code,a.account_name,a.account_type,
      round(coalesce(sum(case
        when a.account_type='asset' then l.debit-l.credit
        when a.account_type in ('liability','equity') then l.credit-l.debit
        else 0 end),0),2) as amount
    from public.accounts a
    left join all_lines l on l.account_id=a.id and l.owner_id=v_owner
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
