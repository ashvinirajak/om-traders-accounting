-- OM TRADERS: safe invoice posting and stock ledger
-- Run this migration once in Supabase SQL Editor. Existing rows are preserved.

create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.products(id),
  invoice_id uuid not null references public.invoices(id),
  invoice_item_id uuid not null unique references public.invoice_items(id),
  movement_type text not null check (movement_type in ('sale','purchase')),
  quantity numeric(14,3) not null check (quantity > 0),
  created_at timestamptz not null default now()
);

alter table public.products
  add column if not exists current_stock numeric(14,3) not null default 0;

-- Initialize the new live stock balance from opening stock only for products
-- that have not yet had any stock movement. Safe to re-run.
update public.products p
set current_stock = coalesce(p.opening_stock, 0)
where p.current_stock = 0
  and coalesce(p.opening_stock, 0) <> 0
  and not exists (
    select 1 from public.stock_movements sm where sm.product_id = p.id
  );

grant select, insert on public.stock_movements to authenticated;

alter table public.stock_movements enable row level security;

drop policy if exists "stock_movements_owner_all" on public.stock_movements;
create policy "stock_movements_owner_all"
on public.stock_movements
for all
to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());

create or replace function public.post_om_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_invoice public.invoices%rowtype;
  v_item record;
  v_stock numeric(14,3);
  v_items integer := 0;
begin
  select * into v_invoice
  from public.invoices
  where id = p_invoice_id and owner_id = auth.uid()
  for update;

  if not found then
    raise exception 'Invoice not found or access denied';
  end if;

  if v_invoice.status <> 'draft' then
    raise exception 'Only Draft invoices can be posted';
  end if;

  if not exists (
    select 1 from public.parties
    where id = v_invoice.party_id and owner_id = auth.uid()
  ) then
    raise exception 'Party not found for this business';
  end if;

  for v_item in
    select ii.id, ii.product_id, ii.quantity
    from public.invoice_items ii
    where ii.invoice_id = v_invoice.id and ii.owner_id = auth.uid()
    order by ii.id
  loop
    v_items := v_items + 1;

    if v_item.quantity is null or v_item.quantity <= 0 then
      raise exception 'Invoice contains an invalid quantity';
    end if;

    select p.current_stock into v_stock
    from public.products p
    where p.id = v_item.product_id and p.owner_id = auth.uid()
    for update;

    if not found then
      raise exception 'A product in this invoice was not found';
    end if;

    if v_invoice.invoice_type = 'sale' and v_stock < v_item.quantity then
      raise exception 'Insufficient stock for product. Available: %, required: %', v_stock, v_item.quantity;
    end if;

    update public.products
    set current_stock = case
      when v_invoice.invoice_type = 'sale' then current_stock - v_item.quantity
      else current_stock + v_item.quantity
    end
    where id = v_item.product_id and owner_id = auth.uid();

    insert into public.stock_movements
      (owner_id, product_id, invoice_id, invoice_item_id, movement_type, quantity)
    values
      (auth.uid(), v_item.product_id, v_invoice.id, v_item.id,
       v_invoice.invoice_type, v_item.quantity);
  end loop;

  if v_items = 0 then
    raise exception 'Cannot post an invoice without at least one item';
  end if;

  update public.invoices
  set status = 'posted'
  where id = v_invoice.id and owner_id = auth.uid();

  return jsonb_build_object(
    'invoice_id', v_invoice.id,
    'invoice_no', v_invoice.invoice_no,
    'status', 'posted',
    'stock_lines', v_items
  );
end;
$$;

revoke all on function public.post_om_invoice(uuid) from public;
grant execute on function public.post_om_invoice(uuid) to authenticated;
