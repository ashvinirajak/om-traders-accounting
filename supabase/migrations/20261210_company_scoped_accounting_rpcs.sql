-- Company-scoped accounting vouchers and financial reports.
-- Depends on the multi-company foundation, membership helpers, and business_id
-- columns introduced by the earlier PR migrations. Not applied to production.

begin;

-- Admin/owner-only mutation helper. Kept in the non-exposed private schema.
create or replace function private.is_business_admin(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.businesses b
     where b.id = p_business_id
       and b.owner_id = (select auth.uid())
  )
  or exists (
    select 1
      from public.business_members bm
     where bm.business_id = p_business_id
       and bm.user_id = (select auth.uid())
       and bm.is_active = true
       and bm.role = 'admin'
  );
$$;

revoke all on function private.is_business_admin(uuid) from public, anon;
grant execute on function private.is_business_admin(uuid) to authenticated;

-- Replace owner_id-wide policies on accounting/report tables. The old
-- permissive policies would otherwise OR together and expose every company.
drop policy if exists accounts_owner_all on public.accounts;
drop policy if exists business_members_accounts_voucher_read on public.accounts;
create policy accounts_company_read on public.accounts
for select to authenticated
using (
  (select private.has_business_scope_permission(business_id, 'reports'))
  or (select private.has_business_scope_permission(business_id, 'vouchers'))
);
create policy accounts_company_admin_all on public.accounts
for all to authenticated
using ((select private.is_business_admin(business_id)))
with check ((select private.is_business_admin(business_id)));

drop policy if exists journal_entries_owner_all on public.journal_entries;
create policy journal_entries_company_reports_read on public.journal_entries
for select to authenticated
using ((select private.has_business_scope_permission(business_id, 'reports')));

drop policy if exists journal_lines_owner_all on public.journal_entry_lines;
create policy journal_lines_company_reports_read on public.journal_entry_lines
for select to authenticated
using ((select private.has_business_scope_permission(business_id, 'reports')));

drop policy if exists accounting_vouchers_read on public.accounting_vouchers;
create policy accounting_vouchers_company_read on public.accounting_vouchers
for select to authenticated
using (
  (select private.has_business_scope_permission(business_id, 'vouchers'))
  or (select private.has_business_scope_permission(business_id, 'reports'))
);

drop policy if exists accounting_voucher_lines_read on public.accounting_voucher_lines;
create policy accounting_voucher_lines_company_read on public.accounting_voucher_lines
for select to authenticated
using (
  (select private.has_business_scope_permission(business_id, 'vouchers'))
  or (select private.has_business_scope_permission(business_id, 'reports'))
);

-- Remove the legacy owner-wide RPC entry points so clients cannot accidentally
-- call a company-ambiguous function after this migration is applied.
drop function if exists public.get_om_financial_reports();
drop function if exists public.create_om_accounting_voucher(uuid, text, text, date, text, jsonb);

-- Company-scoped financial statements. SECURITY INVOKER ensures the SELECT
-- policies above are still enforced in addition to these explicit filters.
create function public.get_om_financial_reports(p_business_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_tb jsonb;
  v_pnl jsonb;
  v_bs jsonb;
  v_debits numeric(14,2);
  v_credits numeric(14,2);
  v_profit numeric(14,2);
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_business_id is null
     or not private.has_business_scope_permission(p_business_id, 'reports') then
    raise exception 'You do not have permission to view reports for this company';
  end if;

  with all_lines as (
    select l.account_id, l.debit, l.credit
      from public.journal_entry_lines l
     where l.business_id = p_business_id
    union all
    select l.account_id, l.debit, l.credit
      from public.accounting_voucher_lines l
      join public.accounting_vouchers v
        on v.id = l.voucher_id
       and v.business_id = l.business_id
     where l.business_id = p_business_id
       and v.status = 'posted'
  )
  select
    coalesce(jsonb_agg(to_jsonb(x) order by x.account_code), '[]'::jsonb),
    coalesce(sum(x.debit), 0),
    coalesce(sum(x.credit), 0)
  into v_tb, v_debits, v_credits
  from (
    select
      a.account_code,
      a.account_name,
      a.account_type,
      round(coalesce(sum(l.debit), 0), 2) as debit,
      round(coalesce(sum(l.credit), 0), 2) as credit,
      round(coalesce(sum(l.debit - l.credit), 0), 2) as net_debit
    from public.accounts a
    left join all_lines l on l.account_id = a.id
    where a.business_id = p_business_id
    group by a.id, a.account_code, a.account_name, a.account_type
  ) x;

  with all_lines as (
    select l.account_id, l.debit, l.credit
      from public.journal_entry_lines l
     where l.business_id = p_business_id
    union all
    select l.account_id, l.debit, l.credit
      from public.accounting_voucher_lines l
      join public.accounting_vouchers v
        on v.id = l.voucher_id
       and v.business_id = l.business_id
     where l.business_id = p_business_id
       and v.status = 'posted'
  )
  select coalesce(sum(
    case
      when a.account_type = 'income' then l.credit - l.debit
      when a.account_type = 'expense' then l.debit - l.credit
      else 0
    end
  ), 0)
  into v_profit
  from public.accounts a
  join all_lines l on l.account_id = a.id
  where a.business_id = p_business_id
    and a.account_type in ('income', 'expense');

  with all_lines as (
    select l.account_id, l.debit, l.credit
      from public.journal_entry_lines l
     where l.business_id = p_business_id
    union all
    select l.account_id, l.debit, l.credit
      from public.accounting_voucher_lines l
      join public.accounting_vouchers v
        on v.id = l.voucher_id
       and v.business_id = l.business_id
     where l.business_id = p_business_id
       and v.status = 'posted'
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code), '[]'::jsonb)
    into v_pnl
    from (
      select
        a.account_code,
        a.account_name,
        a.account_type,
        round(coalesce(sum(
          case
            when a.account_type = 'income' then l.credit - l.debit
            else l.debit - l.credit
          end
        ), 0), 2) as amount
      from public.accounts a
      left join all_lines l on l.account_id = a.id
      where a.business_id = p_business_id
        and a.account_type in ('income', 'expense')
      group by a.id, a.account_code, a.account_name, a.account_type
    ) x;

  with all_lines as (
    select l.account_id, l.debit, l.credit
      from public.journal_entry_lines l
     where l.business_id = p_business_id
    union all
    select l.account_id, l.debit, l.credit
      from public.accounting_voucher_lines l
      join public.accounting_vouchers v
        on v.id = l.voucher_id
       and v.business_id = l.business_id
     where l.business_id = p_business_id
       and v.status = 'posted'
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.account_code), '[]'::jsonb)
    into v_bs
    from (
      select
        a.account_code,
        a.account_name,
        a.account_type,
        round(coalesce(sum(
          case
            when a.account_type = 'asset' then l.debit - l.credit
            when a.account_type in ('liability', 'equity') then l.credit - l.debit
            else 0
          end
        ), 0), 2) as amount
      from public.accounts a
      left join all_lines l on l.account_id = a.id
      where a.business_id = p_business_id
        and a.account_type in ('asset', 'liability', 'equity')
      group by a.id, a.account_code, a.account_name, a.account_type
    ) x;

  if abs(v_profit) > 0.005 then
    v_bs := v_bs || jsonb_build_array(jsonb_build_object(
      'account_code', '3900',
      'account_name', 'Current Period Profit',
      'account_type', 'equity',
      'amount', round(v_profit, 2)
    ));
  end if;

  return jsonb_build_object(
    'trial_balance', v_tb,
    'profit_and_loss', v_pnl,
    'balance_sheet', v_bs,
    'totals', jsonb_build_object(
      'debits', round(v_debits, 2),
      'credits', round(v_credits, 2),
      'net_profit', round(v_profit, 2)
    ),
    'is_balanced', abs(v_debits - v_credits) < 0.01
  );
end;
$function$;

revoke all on function public.get_om_financial_reports(uuid) from public, anon;
grant execute on function public.get_om_financial_reports(uuid) to authenticated;

-- Company-scoped voucher posting. The business owner is resolved from the
-- selected company inside this privileged function; caller-supplied owner_id
-- is checked, never trusted.
create function public.create_om_accounting_voucher(
  p_business_id uuid,
  p_owner_id uuid,
  p_voucher_no text,
  p_voucher_type text,
  p_voucher_date date,
  p_narration text,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_business_owner uuid;
  v_voucher_id uuid;
  v_debit numeric(14,2);
  v_credit numeric(14,2);
  v_count integer;
  v_line jsonb;
  v_account_id uuid;
  v_line_debit numeric(14,2);
  v_line_credit numeric(14,2);
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;
  if p_business_id is null
     or not private.has_business_scope_permission(p_business_id, 'vouchers') then
    raise exception 'You do not have permission to create vouchers for this company';
  end if;

  select b.owner_id into v_business_owner
    from public.businesses b
   where b.id = p_business_id;
  if v_business_owner is null or p_owner_id is distinct from v_business_owner then
    raise exception 'Selected company does not match the supplied business owner';
  end if;

  if p_voucher_type is null or p_voucher_type not in ('journal','contra','payment','receipt') then
    raise exception 'Invalid voucher type';
  end if;
  if p_voucher_no is null or length(trim(p_voucher_no)) = 0 or length(trim(p_voucher_no)) > 50 then
    raise exception 'Voucher number is required (maximum 50 characters)';
  end if;
  if p_voucher_date is null then
    raise exception 'Voucher date is required';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'At least two voucher lines are required';
  end if;

  select count(*),
         coalesce(sum((x->>'debit')::numeric), 0),
         coalesce(sum((x->>'credit')::numeric), 0)
    into v_count, v_debit, v_credit
    from jsonb_array_elements(p_lines) x;

  if v_count < 2 or v_debit <= 0 or abs(v_debit - v_credit) >= 0.01 then
    raise exception 'Voucher is not balanced: debit and credit must match';
  end if;

  insert into public.accounting_vouchers(
    owner_id, business_id, voucher_no, voucher_type, voucher_date,
    narration, total_debit, total_credit, created_by
  ) values (
    v_business_owner, p_business_id, trim(p_voucher_no), p_voucher_type,
    p_voucher_date, nullif(trim(coalesce(p_narration, '')), ''),
    round(v_debit, 2), round(v_credit, 2), v_user
  )
  returning id into v_voucher_id;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_account_id := (v_line->>'account_id')::uuid;
    v_line_debit := round(coalesce((v_line->>'debit')::numeric, 0), 2);
    v_line_credit := round(coalesce((v_line->>'credit')::numeric, 0), 2);

    if v_account_id is null
       or v_line_debit < 0
       or v_line_credit < 0
       or (v_line_debit > 0 and v_line_credit > 0)
       or (v_line_debit = 0 and v_line_credit = 0) then
      raise exception 'Each line must have one ledger and either debit or credit';
    end if;

    if not exists (
      select 1
        from public.accounts a
       where a.id = v_account_id
         and a.owner_id = v_business_owner
         and a.business_id = p_business_id
    ) then
      raise exception 'Ledger does not belong to the selected company';
    end if;

    insert into public.accounting_voucher_lines(
      owner_id, business_id, voucher_id, account_id, debit, credit, memo
    ) values (
      v_business_owner, p_business_id, v_voucher_id, v_account_id,
      v_line_debit, v_line_credit,
      nullif(trim(coalesce(v_line->>'memo', '')), '')
    );
  end loop;

  return jsonb_build_object(
    'voucher_id', v_voucher_id,
    'voucher_no', trim(p_voucher_no),
    'voucher_type', p_voucher_type,
    'status', 'posted',
    'total_debit', round(v_debit, 2),
    'total_credit', round(v_credit, 2)
  );
end;
$function$;

revoke all on function public.create_om_accounting_voucher(uuid, uuid, text, text, date, text, jsonb) from public, anon;
grant execute on function public.create_om_accounting_voucher(uuid, uuid, text, text, date, text, jsonb) to authenticated;

-- Posted vouchers remain immutable through direct browser table access.
revoke insert, update, delete on public.accounting_vouchers from authenticated;
revoke insert, update, delete on public.accounting_voucher_lines from authenticated;

notify pgrst, 'reload schema';
commit;
