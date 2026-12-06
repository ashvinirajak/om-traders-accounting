-- Only unposted drafts may be permanently deleted from the invoice register.
-- Posted invoices must use a controlled reversal/credit-note workflow.
create or replace function public.delete_om_draft_invoice(
  p_invoice_id uuid,
  p_owner_id uuid
) returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_permission text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select * into v_invoice
  from public.invoices
  where id=p_invoice_id and owner_id=p_owner_id
  for update;

  if not found then
    raise exception 'Invoice not found or access denied';
  end if;

  if v_invoice.status <> 'draft' then
    raise exception 'Posted invoices cannot be deleted. Use a controlled reversal/cancellation workflow.';
  end if;

  v_permission := case when v_invoice.invoice_type='sale' then 'sales' else 'purchase' end;
  if not public.has_business_permission(p_owner_id,v_permission) then
    raise exception 'You do not have permission to delete this draft';
  end if;

  if exists (
    select 1 from public.transactions t
    where t.owner_id=p_owner_id and t.invoice_id=p_invoice_id
  ) or exists (
    select 1 from public.stock_movements sm
    where sm.owner_id=p_owner_id and sm.invoice_id=p_invoice_id
  ) or exists (
    select 1 from public.journal_entries je
    where je.owner_id=p_owner_id and je.source_type='invoice' and je.source_id=p_invoice_id
  ) then
    raise exception 'This draft has linked accounting activity and cannot be deleted';
  end if;

  delete from public.invoice_items
  where owner_id=p_owner_id and invoice_id=p_invoice_id;

  delete from public.invoices
  where id=p_invoice_id and owner_id=p_owner_id and status='draft';

  if not found then
    raise exception 'Draft could not be deleted';
  end if;

  return jsonb_build_object('invoice_id',p_invoice_id,'status','deleted');
end;
$$;

revoke all on function public.delete_om_draft_invoice(uuid,uuid) from public, anon;
grant execute on function public.delete_om_draft_invoice(uuid,uuid) to authenticated;
