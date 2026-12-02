-- OM TRADERS: ordered login + accounting voucher database repair.
-- Run once in Supabase SQL Editor after taking a database backup.
-- Safe to re-run: CREATE OR REPLACE / IF NOT EXISTS / DROP POLICY IF EXISTS.
-- This migration does not change existing business records.

BEGIN;

-- 1) Allow an authenticated employee to read only their own membership row.
ALTER TABLE public.business_members ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON TABLE public.business_members TO authenticated;
DROP POLICY IF EXISTS business_members_self_or_owner_read
  ON public.business_members;
CREATE POLICY business_members_self_or_owner_read
ON public.business_members
FOR SELECT
TO authenticated
USING (
  user_id = (SELECT auth.uid())
  OR owner_id = (SELECT auth.uid())
);

-- 2) Create the exact helper signature required by the voucher policies/RPC.
CREATE OR REPLACE FUNCTION public.has_business_permission(
  business_owner uuid,
  permission_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    (SELECT auth.uid()) = business_owner
    OR EXISTS (
      SELECT 1
      FROM public.business_members bm
      WHERE bm.owner_id = business_owner
        AND bm.user_id = (SELECT auth.uid())
        AND (
          bm.role = 'admin'
          OR permission_key IS NULL
          OR bm.permissions -> permission_key = 'true'::jsonb
        )
    );
$function$;

REVOKE ALL ON FUNCTION public.has_business_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_business_permission(uuid, text) TO authenticated;

-- 3) Create the accounting voucher tables and RPC after the permission helper exists.
-- Additive only: leaves legacy invoices, transactions and their journals unchanged.
-- Apply manually in Supabase SQL Editor after reviewing the schema and backup.

create table if not exists public.accounting_vouchers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  voucher_no text not null check (length(trim(voucher_no)) between 1 and 50),
  voucher_type text not null check (voucher_type in ('journal','contra','payment','receipt')),
  voucher_date date not null,
  narration text,
  total_debit numeric(14,2) not null check (total_debit > 0),
  total_credit numeric(14,2) not null check (total_credit > 0),
  status text not null default 'posted' check (status = 'posted'),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique(owner_id, voucher_type, voucher_no),
  check (abs(total_debit-total_credit) < 0.01)
);

create table if not exists public.accounting_voucher_lines (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  voucher_id uuid not null references public.accounting_vouchers(id) on delete restrict,
  account_id uuid not null references public.accounts(id) on delete restrict,
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  memo text,
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0))
);

create index if not exists accounting_vouchers_owner_date_idx
  on public.accounting_vouchers(owner_id, voucher_date desc);
create index if not exists accounting_voucher_lines_voucher_idx
  on public.accounting_voucher_lines(owner_id, voucher_id);

alter table public.accounting_vouchers enable row level security;
alter table public.accounting_voucher_lines enable row level security;

drop policy if exists accounting_vouchers_read on public.accounting_vouchers;
create policy accounting_vouchers_read on public.accounting_vouchers
for select to authenticated
using (public.has_business_permission(owner_id, 'vouchers')
    or public.has_business_permission(owner_id, 'reports'));

drop policy if exists accounting_voucher_lines_read on public.accounting_voucher_lines;
create policy accounting_voucher_lines_read on public.accounting_voucher_lines
for select to authenticated
using (public.has_business_permission(owner_id, 'vouchers')
    or public.has_business_permission(owner_id, 'reports'));

drop policy if exists business_members_accounts_voucher_read on public.accounts;
create policy business_members_accounts_voucher_read on public.accounts
for select to authenticated
using (public.has_business_permission(owner_id, 'vouchers'));

grant select on public.accounting_vouchers, public.accounting_voucher_lines, public.accounts to authenticated;

create or replace function public.create_om_accounting_voucher(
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
set search_path = public
as $function$
declare
  v_user uuid := auth.uid();
  v_voucher_id uuid;
  v_debit numeric(14,2);
  v_credit numeric(14,2);
  v_count integer;
  v_line jsonb;
  v_account_id uuid;
  v_line_debit numeric(14,2);
  v_line_credit numeric(14,2);
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if not public.has_business_permission(p_owner_id, 'vouchers') then
    raise exception 'You do not have permission to create accounting vouchers';
  end if;
  if p_voucher_type not in ('journal','contra','payment','receipt') then
    raise exception 'Invalid voucher type';
  end if;
  if p_voucher_no is null or length(trim(p_voucher_no)) = 0 or length(trim(p_voucher_no)) > 50 then
    raise exception 'Voucher number is required (maximum 50 characters)';
  end if;
  if p_voucher_date is null then raise exception 'Voucher date is required'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'At least two voucher lines are required';
  end if;

  select count(*),
         coalesce(sum((x->>'debit')::numeric),0),
         coalesce(sum((x->>'credit')::numeric),0)
    into v_count,v_debit,v_credit
  from jsonb_array_elements(p_lines) x;

  if v_count < 2 or v_debit <= 0 or abs(v_debit-v_credit) >= 0.01 then
    raise exception 'Voucher is not balanced: debit and credit must match';
  end if;

  insert into public.accounting_vouchers(
    owner_id,voucher_no,voucher_type,voucher_date,narration,total_debit,total_credit,created_by
  ) values (
    p_owner_id,trim(p_voucher_no),p_voucher_type,p_voucher_date,nullif(trim(coalesce(p_narration,'')), ''),
    round(v_debit,2),round(v_credit,2),v_user
  ) returning id into v_voucher_id;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_account_id := (v_line->>'account_id')::uuid;
    v_line_debit := round(coalesce((v_line->>'debit')::numeric,0),2);
    v_line_credit := round(coalesce((v_line->>'credit')::numeric,0),2);
    if v_account_id is null or v_line_debit < 0 or v_line_credit < 0
       or (v_line_debit > 0 and v_line_credit > 0)
       or (v_line_debit = 0 and v_line_credit = 0) then
      raise exception 'Each line must have one ledger and either debit or credit';
    end if;
    if not exists (
      select 1 from public.accounts a
      where a.id=v_account_id and a.owner_id=p_owner_id
    ) then raise exception 'Ledger does not belong to this business'; end if;

    insert into public.accounting_voucher_lines(
      owner_id,voucher_id,account_id,debit,credit,memo
    ) values (
      p_owner_id,v_voucher_id,v_account_id,v_line_debit,v_line_credit,
      nullif(trim(coalesce(v_line->>'memo','')), '')
    );
  end loop;

  return jsonb_build_object(
    'voucher_id',v_voucher_id,'voucher_no',trim(p_voucher_no),
    'voucher_type',p_voucher_type,'status','posted',
    'total_debit',round(v_debit,2),'total_credit',round(v_credit,2)
  );
end;
$function$;

revoke all on function public.create_om_accounting_voucher(uuid,text,text,date,text,jsonb) from public;
grant execute on function public.create_om_accounting_voucher(uuid,text,text,date,text,jsonb) to authenticated;

-- Posted voucher data is intentionally immutable from the browser. Corrections
-- must be made through a separately audited reversal workflow in a later phase.
revoke insert, update, delete on public.accounting_vouchers from authenticated;
revoke insert, update, delete on public.accounting_voucher_lines from authenticated;

-- Reload PostgREST only after all required objects have been created.
NOTIFY pgrst, 'reload schema';

COMMIT;
