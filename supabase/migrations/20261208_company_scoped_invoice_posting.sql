-- Company-scoped invoice posting and automatic accounting journals.
-- Depends on 20261205_multi_company_scope_foundation.sql and
-- 20261206_multi_company_membership_primitives.sql.
-- This migration is intentionally NOT applied to the live database here.

begin;

create or replace function public.post_om_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_invoice public.invoices%rowtype;
  v_business_owner uuid;
  v_resolved_business_id uuid;
  v_business_count integer;
  v_legacy_single_company boolean := false;
  v_item record;
  v_stock numeric(14,3);
  v_items integer := 0;
  v_permission text;
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;

  select i.*
    into v_invoice
    from public.invoices i
   where i.id = p_invoice_id
   for update;

  if not found then
    raise exception 'Invoice not found or access denied';
  end if;

  -- Backward compatibility for the existing single-company UI, which has not
  -- yet started sending business_id. Never guess when an owner has multiple companies.
  if v_invoice.business_id is null then
    select count(*), (array_agg(b.id))[1]
      into v_business_count, v_resolved_business_id
      from public.businesses b
     where b.owner_id = v_invoice.owner_id;
    if v_business_count <> 1 then
      raise exception 'Invoice company could not be resolved safely: expected exactly one company for legacy invoice';
    end if;
    v_invoice.business_id := v_resolved_business_id;
    v_legacy_single_company := true;
    update public.invoices
       set business_id = v_invoice.business_id
     where id = v_invoice.id
       and owner_id = v_invoice.owner_id
       and business_id is null;
  end if;

  select b.owner_id
    into v_business_owner
    from public.businesses b
   where b.id = v_invoice.business_id;

  if v_business_owner is null or v_invoice.owner_id <> v_business_owner then
    raise exception 'Invoice does not belong to the selected company';
  end if;

  if not private.is_business_member(v_invoice.business_id) then
    raise exception 'You are not an active member of this company';
  end if;

  if v_invoice.invoice_type not in ('sale', 'purchase') then
    raise exception 'Invalid invoice type';
  end if;

  v_permission := case when v_invoice.invoice_type = 'sale' then 'sales' else 'purchase' end;
  if not private.has_business_scope_permission(v_invoice.business_id, v_permission) then
    raise exception 'You do not have permission to post this invoice';
  end if;

  if v_invoice.status is distinct from 'draft' then
    raise exception 'Only Draft invoices can be posted';
  end if;

  if v_legacy_single_company then
    if v_invoice.party_id is not null then
      update public.parties
         set business_id = v_invoice.business_id
       where id = v_invoice.party_id
         and owner_id = v_business_owner
         and business_id is null;
    end if;
    update public.invoice_items
       set business_id = v_invoice.business_id
     where invoice_id = v_invoice.id
       and owner_id = v_business_owner
       and business_id is null;
  end if;

  if exists (
    select 1 from public.invoice_items ii
     where ii.invoice_id = v_invoice.id
       and (ii.owner_id <> v_business_owner
         or ii.business_id is distinct from v_invoice.business_id)
  ) then
    raise exception 'Invoice items do not all belong to this company';
  end if;

  if v_invoice.party_id is not null and not exists (
    select 1
      from public.parties p
     where p.id = v_invoice.party_id
       and p.owner_id = v_business_owner
       and p.business_id = v_invoice.business_id
  ) then
    raise exception 'Party does not belong to this company';
  end if;

  for v_item in
    select ii.id, ii.product_id, ii.quantity
      from public.invoice_items ii
     where ii.invoice_id = v_invoice.id
       and ii.owner_id = v_business_owner
       and ii.business_id = v_invoice.business_id
     order by ii.id
  loop
    v_items := v_items + 1;

    if v_item.quantity is null or v_item.quantity <= 0 or v_item.product_id is null then
      raise exception 'Invoice contains an invalid item or quantity';
    end if;

    if v_legacy_single_company then
      update public.products
         set business_id = v_invoice.business_id
       where id = v_item.product_id
         and owner_id = v_business_owner
         and business_id is null;
    end if;

    select p.current_stock
      into v_stock
      from public.products p
     where p.id = v_item.product_id
       and p.owner_id = v_business_owner
       and p.business_id = v_invoice.business_id
     for update;

    if not found then
      raise exception 'A product in this invoice does not belong to this company';
    end if;

    if v_invoice.invoice_type = 'sale' and v_stock < v_item.quantity then
      raise exception 'Insufficient stock for product. Available: %, required: %',
        v_stock, v_item.quantity;
    end if;

    update public.products
       set current_stock = case
         when v_invoice.invoice_type = 'sale' then current_stock - v_item.quantity
         else current_stock + v_item.quantity
       end
     where id = v_item.product_id
       and owner_id = v_business_owner
       and business_id = v_invoice.business_id;

    insert into public.stock_movements (
      owner_id, business_id, product_id, invoice_id, invoice_item_id,
      movement_type, quantity
    )
    values (
      v_business_owner, v_invoice.business_id, v_item.product_id,
      v_invoice.id, v_item.id, v_invoice.invoice_type, v_item.quantity
    );
  end loop;

  if v_items = 0 then
    raise exception 'Cannot post an invoice without at least one item';
  end if;

  update public.invoices
     set status = 'posted'
   where id = v_invoice.id
     and owner_id = v_business_owner
     and business_id = v_invoice.business_id;

  return jsonb_build_object(
    'invoice_id', v_invoice.id,
    'invoice_no', v_invoice.invoice_no,
    'business_id', v_invoice.business_id,
    'status', 'posted',
    'stock_lines', v_items
  );
end;
$$;

-- Automatic invoice journals now resolve ledgers inside the invoice's company.
create or replace function public.write_om_invoice_journal(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_entry uuid;
  v_ar uuid;
  v_ap uuid;
  v_inventory uuid;
  v_input_gst uuid;
  v_output_gst uuid;
  v_sales uuid;
  v_adjustment uuid;
  v_base numeric(14,2);
  v_tax numeric(14,2);
  v_total numeric(14,2);
begin
  select i.*
    into v_inv
    from public.invoices i
   where i.id = p_invoice_id
     and i.status = 'posted'
     and i.business_id is not null;

  if not found then
    return;
  end if;

  insert into public.journal_entries (
    owner_id, business_id, entry_date, narration, source_type, source_id
  )
  values (
    v_inv.owner_id, v_inv.business_id, v_inv.invoice_date,
    'Auto journal for invoice ' || v_inv.invoice_no, 'invoice', v_inv.id
  )
  on conflict (owner_id, source_type, source_id) do nothing
  returning id into v_entry;

  if v_entry is null then
    return;
  end if;

  select a.id into v_ar from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '1100';
  select a.id into v_ap from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '2000';
  select a.id into v_inventory from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '1200';
  select a.id into v_input_gst from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '1300';
  select a.id into v_output_gst from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '2100';
  select a.id into v_sales from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '4000';

  v_base := greatest(0, round(coalesce(v_inv.subtotal, 0) - coalesce(v_inv.discount, 0), 2));
  v_tax := round(coalesce(v_inv.tax_amount, 0), 2);
  v_total := round(coalesce(v_inv.total_amount, 0), 2);

  if v_inv.invoice_type = 'sale' then
    if v_ar is null or v_sales is null or (v_tax > 0 and v_output_gst is null) then
      raise exception 'Required Sales, Customer or Output GST ledger is missing for this company';
    end if;

    insert into public.journal_entry_lines (
      owner_id, business_id, journal_entry_id, account_id, debit, memo
    ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_ar, v_total, 'Customer receivable');

    if v_base > 0 then
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, credit, memo
      ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_sales, v_base, 'Sales revenue');
    end if;

    if v_tax > 0 then
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, credit, memo
      ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_output_gst, v_tax, 'Output GST');
    end if;

    if abs(v_total - v_base - v_tax) > 0.009 then
      select a.id into v_adjustment from public.accounts a
       where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
         and a.account_code = '7000';
      if v_adjustment is null then
        raise exception 'Sales adjustment ledger is missing for this company';
      end if;
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, credit, memo
      ) values (
        v_inv.owner_id, v_inv.business_id, v_entry, v_adjustment,
        round(v_total - v_base - v_tax, 2), 'Invoice adjustment'
      );
    end if;
  else
    if v_ap is null or v_inventory is null or (v_tax > 0 and v_input_gst is null) then
      raise exception 'Required Supplier, Inventory or Input GST ledger is missing for this company';
    end if;

    if v_base > 0 then
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, debit, memo
      ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_inventory, v_base, 'Inventory purchase');
    end if;

    if v_tax > 0 then
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, debit, memo
      ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_input_gst, v_tax, 'Input GST');
    end if;

    insert into public.journal_entry_lines (
      owner_id, business_id, journal_entry_id, account_id, credit, memo
    ) values (v_inv.owner_id, v_inv.business_id, v_entry, v_ap, v_total, 'Supplier payable');

    if abs(v_total - v_base - v_tax) > 0.009 then
      select a.id into v_adjustment from public.accounts a
       where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
         and a.account_code = '6000';
      if v_adjustment is null then
        raise exception 'Purchase adjustment ledger is missing for this company';
      end if;
      insert into public.journal_entry_lines (
        owner_id, business_id, journal_entry_id, account_id, debit, memo
      ) values (
        v_inv.owner_id, v_inv.business_id, v_entry, v_adjustment,
        round(v_total - v_base - v_tax, 2), 'Invoice adjustment'
      );
    end if;
  end if;
end;
$$;

-- Recalculate COGS using purchases and ledgers from the same company only.
create or replace function public.refresh_om_sale_cogs(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invoices%rowtype;
  v_entry uuid;
  v_cogs uuid;
  v_inventory uuid;
  v_cost numeric(14,2);
begin
  select i.* into v_inv
    from public.invoices i
   where i.id = p_invoice_id
     and i.status = 'posted'
     and i.invoice_type = 'sale'
     and i.business_id is not null;

  if not found then
    return;
  end if;

  select je.id into v_entry
    from public.journal_entries je
   where je.owner_id = v_inv.owner_id
     and je.business_id = v_inv.business_id
     and je.source_type = 'invoice'
     and je.source_id = v_inv.id;

  if v_entry is null then
    return;
  end if;

  select a.id into v_cogs from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '5000';
  select a.id into v_inventory from public.accounts a
   where a.owner_id = v_inv.owner_id and a.business_id = v_inv.business_id
     and a.account_code = '1200';

  if v_cogs is null or v_inventory is null then
    raise exception 'COGS or Inventory account is missing for this company';
  end if;

  delete from public.journal_entry_lines
   where journal_entry_id = v_entry
     and business_id = v_inv.business_id
     and account_id in (v_cogs, v_inventory);

  select round(coalesce(sum(
    ii.quantity * coalesce(
      (
        select sum(pi.quantity * pi.rate) / nullif(sum(pi.quantity), 0)
          from public.invoice_items pi
          join public.invoices pinv on pinv.id = pi.invoice_id
         where pi.product_id = ii.product_id
           and pi.business_id = v_inv.business_id
           and pinv.business_id = v_inv.business_id
           and pinv.invoice_type = 'purchase'
           and pinv.status = 'posted'
           and pinv.invoice_date <= v_inv.invoice_date
      ),
      p.purchase_rate,
      0
    )
  ), 0), 2)
    into v_cost
    from public.invoice_items ii
    left join public.products p
      on p.id = ii.product_id
     and p.owner_id = v_inv.owner_id
     and p.business_id = v_inv.business_id
   where ii.invoice_id = v_inv.id
     and ii.business_id = v_inv.business_id;

  if v_cost > 0 then
    insert into public.journal_entry_lines (
      owner_id, business_id, journal_entry_id, account_id, debit, memo
    ) values (
      v_inv.owner_id, v_inv.business_id, v_entry, v_cogs, v_cost,
      'COGS at weighted-average posted purchase cost'
    );

    insert into public.journal_entry_lines (
      owner_id, business_id, journal_entry_id, account_id, credit, memo
    ) values (
      v_inv.owner_id, v_inv.business_id, v_entry, v_inventory, v_cost,
      'Inventory issued at weighted-average purchase cost'
    );
  end if;
end;
$$;

-- These functions are internal trigger targets; preserve their restricted ACL.
revoke all on function public.post_om_invoice(uuid) from public, anon;
grant execute on function public.post_om_invoice(uuid) to authenticated;

commit;
