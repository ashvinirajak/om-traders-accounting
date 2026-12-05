-- Company-scoped RLS for operational accounting data.
-- Depends on the multi-company membership helpers and business_id backfill.
-- Replaces owner_id-wide permissive policies; never enables company switching
-- by itself until all migration prerequisites and workflow tests pass.

begin;

-- Parties: owners/admins and employees with party/sales/purchase access.
drop policy if exists parties_owner_access on public.parties;
drop policy if exists business_members_parties_read_for_vouchers on public.parties;
create policy parties_company_access on public.parties
for all to authenticated
using (
  business_id is not null
  and (
    (select private.has_business_scope_permission(business_id, 'parties'))
    or (select private.has_business_scope_permission(business_id, 'sales'))
    or (select private.has_business_scope_permission(business_id, 'purchase'))
  )
)
with check (
  business_id is not null
  and (
    (select private.has_business_scope_permission(business_id, 'parties'))
    or (select private.has_business_scope_permission(business_id, 'sales'))
    or (select private.has_business_scope_permission(business_id, 'purchase'))
  )
);

-- Products: owners/admins and employees with stock/sales/purchase access.
drop policy if exists products_owner_access on public.products;
drop policy if exists business_members_products_read_for_vouchers on public.products;
create policy products_company_access on public.products
for all to authenticated
using (
  business_id is not null
  and (
    (select private.has_business_scope_permission(business_id, 'stock'))
    or (select private.has_business_scope_permission(business_id, 'sales'))
    or (select private.has_business_scope_permission(business_id, 'purchase'))
  )
)
with check (
  business_id is not null
  and (
    (select private.has_business_scope_permission(business_id, 'stock'))
    or (select private.has_business_scope_permission(business_id, 'sales'))
    or (select private.has_business_scope_permission(business_id, 'purchase'))
  )
);

-- Invoices: the selected invoice type determines the required permission.
drop policy if exists invoices_owner_access on public.invoices;
drop policy if exists business_members_invoices_read on public.invoices;
create policy invoices_company_access on public.invoices
for all to authenticated
using (
  business_id is not null
  and case invoice_type
    when 'sale' then (select private.has_business_scope_permission(business_id, 'sales'))
    when 'purchase' then (select private.has_business_scope_permission(business_id, 'purchase'))
    else false
  end
  and (
    party_id is null
    or exists (
      select 1 from public.parties p
       where p.id = invoices.party_id
         and p.business_id = invoices.business_id
         and p.owner_id = invoices.owner_id
    )
  )
)
with check (
  business_id is not null
  and case invoice_type
    when 'sale' then (select private.has_business_scope_permission(business_id, 'sales'))
    when 'purchase' then (select private.has_business_scope_permission(business_id, 'purchase'))
    else false
  end
  and (
    party_id is null
    or exists (
      select 1 from public.parties p
       where p.id = invoices.party_id
         and p.business_id = invoices.business_id
         and p.owner_id = invoices.owner_id
    )
  )
);

-- Invoice items inherit permission from their parent invoice and must match
-- both its business_id and owner_id. This prevents cross-company item links.
drop policy if exists invoice_items_owner_access on public.invoice_items;
drop policy if exists business_members_invoice_items_read on public.invoice_items;
create policy invoice_items_company_access on public.invoice_items
for all to authenticated
using (
  business_id is not null
  and exists (
    select 1
      from public.invoices i
     where i.id = invoice_items.invoice_id
       and i.business_id = invoice_items.business_id
       and i.owner_id = invoice_items.owner_id
       and (
         invoice_items.product_id is null
         or exists (
           select 1 from public.products p
            where p.id = invoice_items.product_id
              and p.business_id = invoice_items.business_id
              and p.owner_id = invoice_items.owner_id
         )
       )
       and case i.invoice_type
         when 'sale' then (select private.has_business_scope_permission(i.business_id, 'sales'))
         when 'purchase' then (select private.has_business_scope_permission(i.business_id, 'purchase'))
         else false
       end
  )
)
with check (
  business_id is not null
  and exists (
    select 1
      from public.invoices i
     where i.id = invoice_items.invoice_id
       and i.business_id = invoice_items.business_id
       and i.owner_id = invoice_items.owner_id
       and (
         invoice_items.product_id is null
         or exists (
           select 1 from public.products p
            where p.id = invoice_items.product_id
              and p.business_id = invoice_items.business_id
              and p.owner_id = invoice_items.owner_id
         )
       )
       and case i.invoice_type
         when 'sale' then (select private.has_business_scope_permission(i.business_id, 'sales'))
         when 'purchase' then (select private.has_business_scope_permission(i.business_id, 'purchase'))
         else false
       end
  )
);

-- Receipts belong to Sales permission; Payments belong to Purchase permission.
drop policy if exists transactions_owner_access on public.transactions;
create policy transactions_company_access on public.transactions
for all to authenticated
using (
  business_id is not null
  and case transaction_type
    when 'receipt' then (select private.has_business_scope_permission(business_id, 'sales'))
    when 'payment' then (select private.has_business_scope_permission(business_id, 'purchase'))
    else false
  end
  and (
    party_id is null
    or exists (
      select 1 from public.parties p
       where p.id = transactions.party_id
         and p.business_id = transactions.business_id
         and p.owner_id = transactions.owner_id
    )
  )
  and (
    invoice_id is null
    or exists (
      select 1 from public.invoices i
       where i.id = transactions.invoice_id
         and i.business_id = transactions.business_id
         and i.owner_id = transactions.owner_id
    )
  )
)
with check (
  business_id is not null
  and case transaction_type
    when 'receipt' then (select private.has_business_scope_permission(business_id, 'sales'))
    when 'payment' then (select private.has_business_scope_permission(business_id, 'purchase'))
    else false
  end
  and (
    party_id is null
    or exists (
      select 1 from public.parties p
       where p.id = transactions.party_id
         and p.business_id = transactions.business_id
         and p.owner_id = transactions.owner_id
    )
  )
  and (
    invoice_id is null
    or exists (
      select 1 from public.invoices i
       where i.id = transactions.invoice_id
         and i.business_id = transactions.business_id
         and i.owner_id = transactions.owner_id
    )
  )
);

-- Stock history is read-only from the browser; stock movements are written by
-- the invoice-posting database function and its trigger path.
drop policy if exists stock_movements_owner_all on public.stock_movements;
drop policy if exists stock_movements_business_read on public.stock_movements;
create policy stock_movements_company_read on public.stock_movements
for select to authenticated
using (
  business_id is not null
  and (
    (select private.has_business_scope_permission(business_id, 'stock'))
    or (select private.has_business_scope_permission(business_id, 'sales'))
    or (select private.has_business_scope_permission(business_id, 'purchase'))
  )
);

commit;
