-- Safe, atomic correction of a posted invoice.
-- Stock, stock movements, invoice lines, journal, GST totals and COGS refresh together.
create table if not exists public.invoice_edit_audit (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  edited_by uuid not null references auth.users(id),
  edited_at timestamptz not null default now(),
  old_snapshot jsonb not null,
  new_snapshot jsonb not null
);
alter table public.invoice_edit_audit enable row level security;
revoke all on public.invoice_edit_audit from anon, authenticated;
grant select on public.invoice_edit_audit to authenticated;
drop policy if exists "Business members can read invoice edit history" on public.invoice_edit_audit;
create policy "Business members can read invoice edit history"
on public.invoice_edit_audit for select to authenticated
using (
  exists (
    select 1 from public.invoices i
    where i.id=invoice_edit_audit.invoice_id
      and public.has_business_permission(invoice_edit_audit.owner_id,
        case when i.invoice_type='sale' then 'sales' else 'purchase' end)
  )
);

create or replace function public.update_om_posted_invoice(
 p_invoice_id uuid,
 p_owner_id uuid,
 p_invoice_no text,
 p_party_id uuid,
 p_invoice_date date,
 p_discount numeric,
 p_notes text,
 p_lines jsonb
) returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
 v_invoice public.invoices%rowtype;
 v_line jsonb;
 v_product_id uuid;
 v_item_id uuid;
 v_qty numeric(14,3);
 v_rate numeric(14,2);
 v_gst numeric(7,3);
 v_amount numeric(14,2);
 v_name text;
 v_subtotal numeric(14,2):=0;
 v_tax numeric(14,2):=0;
 v_total numeric(14,2):=0;
 v_discount numeric(14,2);
 v_line_discount numeric(14,2);
 v_allocated numeric(14,2):=0;
 v_cumulative numeric(14,2):=0;
 v_count integer;
 v_idx integer:=0;
 v_product_ids uuid[];
 v_expected integer;
 v_updated integer;
 v_linked boolean;
 v_old_snapshot jsonb;
 v_new_snapshot jsonb;
 v_sale_id uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into v_invoice
 from public.invoices
 where id=p_invoice_id and owner_id=p_owner_id and status='posted'
 for update;
 if not found then raise exception 'Posted invoice not found or access denied'; end if;
 if not public.has_business_permission(p_owner_id,case when v_invoice.invoice_type='sale' then 'sales' else 'purchase' end) then
  raise exception 'Invoice correction permission denied';
 end if;
 if p_invoice_date is distinct from v_invoice.invoice_date then
  raise exception 'Posted invoice date cannot be changed. Use a proper credit/debit note for period corrections.';
 end if;
 if p_invoice_no is null or length(trim(p_invoice_no)) not between 1 and 50 then
  raise exception 'Invoice number must contain 1 to 50 characters';
 end if;
 if exists(select 1 from public.invoices i where i.owner_id=p_owner_id and i.invoice_type=v_invoice.invoice_type
  and i.invoice_no=trim(p_invoice_no) and i.id<>p_invoice_id) then
  raise exception 'This invoice number is already used';
 end if;
 if not exists(select 1 from public.parties p where p.id=p_party_id and p.owner_id=p_owner_id
  and ((v_invoice.invoice_type='sale' and p.party_type in ('customer','both'))
    or (v_invoice.invoice_type='purchase' and p.party_type in ('supplier','both')))) then
  raise exception 'Party does not match this invoice type';
 end if;
 select exists(select 1 from public.transactions t where t.owner_id=p_owner_id and t.invoice_id=p_invoice_id) into v_linked;
 if v_linked and p_party_id is distinct from v_invoice.party_id then
  raise exception 'Party cannot be changed while this invoice has linked Payment/Receipt entries';
 end if;
 if p_lines is null or jsonb_typeof(p_lines)<>'array' then raise exception 'Invoice items are required'; end if;
 v_count:=jsonb_array_length(p_lines);
 if v_count<1 or v_count>100 then raise exception 'Invoice must contain 1 to 100 items'; end if;
 v_discount:=round(coalesce(p_discount,0),2);
 if v_discount<0 then raise exception 'Discount cannot be negative'; end if;

 for v_line in select value from jsonb_array_elements(p_lines) loop
  v_product_id:=(v_line->>'product_id')::uuid;
  v_qty:=(v_line->>'quantity')::numeric;
  v_rate:=(v_line->>'rate')::numeric;
  v_gst:=coalesce((v_line->>'gst_percent')::numeric,0);
  if v_product_id is null or v_qty is null or v_qty<=0 or v_rate is null or v_rate<0 or v_gst<0 or v_gst>100 then
   raise exception 'Invalid product, quantity, rate or GST';
  end if;
  select p.name into v_name from public.products p where p.id=v_product_id and p.owner_id=p_owner_id;
  if not found then raise exception 'A product does not belong to this business'; end if;
  v_subtotal:=v_subtotal+round(v_qty*v_rate,2);
 end loop;
 v_subtotal:=round(v_subtotal,2);
 if v_discount>v_subtotal then raise exception 'Discount cannot exceed subtotal'; end if;

 v_old_snapshot:=jsonb_build_object(
  'invoice',to_jsonb(v_invoice),
  'items',(select coalesce(jsonb_agg(to_jsonb(ii) order by ii.id),'[]'::jsonb) from public.invoice_items ii where ii.invoice_id=p_invoice_id and ii.owner_id=p_owner_id),
  'stock_movements',(select coalesce(jsonb_agg(to_jsonb(sm) order by sm.id),'[]'::jsonb) from public.stock_movements sm where sm.invoice_id=p_invoice_id and sm.owner_id=p_owner_id),
  'journal',(select coalesce(jsonb_agg(jsonb_build_object('entry',to_jsonb(je),'lines',(select coalesce(jsonb_agg(to_jsonb(jl)),'[]'::jsonb) from public.journal_entry_lines jl where jl.journal_entry_id=je.id))),'[]'::jsonb) from public.journal_entries je where je.owner_id=p_owner_id and je.source_type='invoice' and je.source_id=p_invoice_id)
 );

 select array_agg(distinct x.product_id) into v_product_ids
 from (
  select ii.product_id from public.invoice_items ii where ii.invoice_id=p_invoice_id and ii.owner_id=p_owner_id
  union
  select (j->>'product_id')::uuid from jsonb_array_elements(p_lines) j
 ) x;
 select count(*) into v_expected from unnest(v_product_ids);
 perform p.id from public.products p where p.owner_id=p_owner_id and p.id=any(v_product_ids) order by p.id for update;
 if (select count(*) from public.products p where p.owner_id=p_owner_id and p.id=any(v_product_ids))<>v_expected then
  raise exception 'One or more products are missing from this business';
 end if;

 with new_qty as (
  select (j->>'product_id')::uuid product_id,sum((j->>'quantity')::numeric) qty
  from jsonb_array_elements(p_lines) j group by 1
 ), old_qty as (
  select ii.product_id,sum(ii.quantity) qty from public.invoice_items ii
  where ii.invoice_id=p_invoice_id and ii.owner_id=p_owner_id group by ii.product_id
 ), deltas as (
  select coalesce(o.product_id,n.product_id) product_id,
   case when v_invoice.invoice_type='sale' then coalesce(o.qty,0)-coalesce(n.qty,0)
        else coalesce(n.qty,0)-coalesce(o.qty,0) end delta
  from old_qty o full join new_qty n on n.product_id=o.product_id
 )
 update public.products p
 set current_stock=p.current_stock+d.delta
 from deltas d
 where p.id=d.product_id and p.owner_id=p_owner_id
   and p.current_stock+d.delta>=0;
 get diagnostics v_updated=row_count;
 if v_updated<>v_expected then
  raise exception 'Correction would make stock negative. Check available stock before saving.';
 end if;

 delete from public.stock_movements where invoice_id=p_invoice_id and owner_id=p_owner_id;
 delete from public.invoice_items where invoice_id=p_invoice_id and owner_id=p_owner_id;

 v_idx:=0;
 for v_line in select value from jsonb_array_elements(p_lines) loop
  v_idx:=v_idx+1;
  v_product_id:=(v_line->>'product_id')::uuid;
  v_qty:=(v_line->>'quantity')::numeric;
  v_rate:=(v_line->>'rate')::numeric;
  v_gst:=coalesce((v_line->>'gst_percent')::numeric,0);
  v_amount:=round(v_qty*v_rate,2);
  v_cumulative:=v_cumulative+v_amount;
  if v_idx=v_count then v_line_discount:=round(v_discount-v_allocated,2);
  else v_line_discount:=round(v_discount*v_cumulative/nullif(v_subtotal,0),2)-v_allocated; end if;
  v_allocated:=v_allocated+v_line_discount;
  v_tax:=v_tax+round(greatest(0,v_amount-v_line_discount)*v_gst/100,2);
  select p.name into v_name from public.products p where p.id=v_product_id and p.owner_id=p_owner_id;
  insert into public.invoice_items(owner_id,invoice_id,product_id,description,quantity,rate,gst_percent,amount)
  values(p_owner_id,p_invoice_id,v_product_id,v_name,v_qty,v_rate,v_gst,v_amount)
  returning id into v_item_id;
  insert into public.stock_movements(owner_id,product_id,invoice_id,invoice_item_id,movement_type,quantity)
  values(p_owner_id,(v_line->>'product_id')::uuid,p_invoice_id,v_item_id,v_invoice.invoice_type,v_qty);
 end loop;
 v_tax:=round(v_tax,2);
 v_total:=round(greatest(0,v_subtotal+v_tax-v_discount),2);
 if coalesce((select sum(t.amount) from public.transactions t where t.owner_id=p_owner_id and t.invoice_id=p_invoice_id),0)>v_total then
  raise exception 'New invoice total is lower than linked Payment/Receipt total';
 end if;
 update public.invoices
 set invoice_no=trim(p_invoice_no),party_id=p_party_id,subtotal=v_subtotal,tax_amount=v_tax,
  discount=v_discount,total_amount=v_total,notes=case when p_notes is null then notes else nullif(trim(p_notes),'') end
 where id=p_invoice_id and owner_id=p_owner_id and status='posted';

 delete from public.journal_entries where owner_id=p_owner_id and source_type='invoice' and source_id=p_invoice_id;
 perform public.write_om_invoice_journal(p_invoice_id);
 if v_invoice.invoice_type='sale' then
  perform public.refresh_om_sale_cogs(p_invoice_id);
 else
  for v_sale_id in
   select distinct si.id
   from public.invoices si join public.invoice_items sii on sii.invoice_id=si.id
   where si.owner_id=p_owner_id and si.invoice_type='sale' and si.status='posted'
    and si.invoice_date>=v_invoice.invoice_date and sii.product_id=any(v_product_ids)
   order by si.id
  loop
   perform public.refresh_om_sale_cogs(v_sale_id);
  end loop;
 end if;

 select jsonb_build_object(
  'invoice',(select to_jsonb(i) from public.invoices i where i.id=p_invoice_id),
  'items',(select coalesce(jsonb_agg(to_jsonb(ii) order by ii.id),'[]'::jsonb) from public.invoice_items ii where ii.invoice_id=p_invoice_id),
  'stock_movements',(select coalesce(jsonb_agg(to_jsonb(sm) order by sm.id),'[]'::jsonb) from public.stock_movements sm where sm.invoice_id=p_invoice_id),
  'journal',(select coalesce(jsonb_agg(jsonb_build_object('entry',to_jsonb(je),'lines',(select coalesce(jsonb_agg(to_jsonb(jl)),'[]'::jsonb) from public.journal_entry_lines jl where jl.journal_entry_id=je.id))),'[]'::jsonb) from public.journal_entries je where je.owner_id=p_owner_id and je.source_type='invoice' and je.source_id=p_invoice_id)
 ) into v_new_snapshot;
 insert into public.invoice_edit_audit(owner_id,invoice_id,edited_by,old_snapshot,new_snapshot)
 values(p_owner_id,p_invoice_id,auth.uid(),v_old_snapshot,v_new_snapshot);

 return jsonb_build_object('invoice_id',p_invoice_id,'invoice_no',trim(p_invoice_no),'status','posted',
  'subtotal',v_subtotal,'tax_amount',v_tax,'discount',v_discount,'total_amount',v_total,'items',v_count);
end;
$$;

revoke all on function public.update_om_posted_invoice(uuid,uuid,text,uuid,date,numeric,text,jsonb) from public;
grant execute on function public.update_om_posted_invoice(uuid,uuid,text,uuid,date,numeric,text,jsonb) to authenticated;
