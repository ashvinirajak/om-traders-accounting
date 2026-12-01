-- OM TRADERS: business-member permission policies
-- Additive and non-destructive: preserves existing rows, owner policies, and functions.
-- Admin members have full access. Employee access is controlled by permissions JSON.
-- Apply after confirming the owner/member mapping in business_members.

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

-- A member may read the business profile, but only the owner can change it.
DROP POLICY IF EXISTS business_members_read_business_profile ON public.businesses;
CREATE POLICY business_members_read_business_profile
ON public.businesses
FOR SELECT
TO authenticated
USING (public.has_business_permission(owner_id, NULL));

-- Parties
DROP POLICY IF EXISTS business_members_parties_access ON public.parties;
CREATE POLICY business_members_parties_access
ON public.parties
FOR ALL
TO authenticated
USING (public.has_business_permission(owner_id, 'parties'))
WITH CHECK (public.has_business_permission(owner_id, 'parties'));

-- Products and stock movements
DROP POLICY IF EXISTS business_members_products_access ON public.products;
CREATE POLICY business_members_products_access
ON public.products
FOR ALL
TO authenticated
USING (public.has_business_permission(owner_id, 'stock'))
WITH CHECK (public.has_business_permission(owner_id, 'stock'));

DROP POLICY IF EXISTS business_members_stock_movements_access ON public.stock_movements;
CREATE POLICY business_members_stock_movements_access
ON public.stock_movements
FOR ALL
TO authenticated
USING (public.has_business_permission(owner_id, 'stock'))
WITH CHECK (public.has_business_permission(owner_id, 'stock'));

-- Sales and purchase invoices: permission follows invoice_type.
DROP POLICY IF EXISTS business_members_invoices_access ON public.invoices;
CREATE POLICY business_members_invoices_access
ON public.invoices
FOR ALL
TO authenticated
USING (
  public.has_business_permission(
    owner_id,
    CASE invoice_type
      WHEN 'sale' THEN 'sales'
      WHEN 'purchase' THEN 'purchase'
      ELSE ''
    END
  )
)
WITH CHECK (
  public.has_business_permission(
    owner_id,
    CASE invoice_type
      WHEN 'sale' THEN 'sales'
      WHEN 'purchase' THEN 'purchase'
      ELSE ''
    END
  )
);

-- Invoice items inherit the permission of their parent invoice.
DROP POLICY IF EXISTS business_members_invoice_items_access ON public.invoice_items;
CREATE POLICY business_members_invoice_items_access
ON public.invoice_items
FOR ALL
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.invoices i
    WHERE i.id = invoice_id
      AND i.owner_id = invoice_items.owner_id
      AND public.has_business_permission(
        i.owner_id,
        CASE i.invoice_type
          WHEN 'sale' THEN 'sales'
          WHEN 'purchase' THEN 'purchase'
          ELSE ''
        END
      )
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.invoices i
    WHERE i.id = invoice_id
      AND i.owner_id = invoice_items.owner_id
      AND public.has_business_permission(
        i.owner_id,
        CASE i.invoice_type
          WHEN 'sale' THEN 'sales'
          WHEN 'purchase' THEN 'purchase'
          ELSE ''
        END
      )
  )
);

-- Receipts are governed by sales permission; supplier payments by purchase permission.
DROP POLICY IF EXISTS business_members_transactions_access ON public.transactions;
CREATE POLICY business_members_transactions_access
ON public.transactions
FOR ALL
TO authenticated
USING (
  public.has_business_permission(
    owner_id,
    CASE transaction_type
      WHEN 'receipt' THEN 'sales'
      WHEN 'payment' THEN 'purchase'
      ELSE ''
    END
  )
)
WITH CHECK (
  public.has_business_permission(
    owner_id,
    CASE transaction_type
      WHEN 'receipt' THEN 'sales'
      WHEN 'payment' THEN 'purchase'
      ELSE ''
    END
  )
);

-- Reports are read-only for employees unless their reports permission is enabled.
DROP POLICY IF EXISTS business_members_accounts_read ON public.accounts;
CREATE POLICY business_members_accounts_read
ON public.accounts
FOR SELECT
TO authenticated
USING (public.has_business_permission(owner_id, 'reports'));

DROP POLICY IF EXISTS business_members_journal_entries_read ON public.journal_entries;
CREATE POLICY business_members_journal_entries_read
ON public.journal_entries
FOR SELECT
TO authenticated
USING (public.has_business_permission(owner_id, 'reports'));

DROP POLICY IF EXISTS business_members_journal_lines_read ON public.journal_entry_lines;
CREATE POLICY business_members_journal_lines_read
ON public.journal_entry_lines
FOR SELECT
TO authenticated
USING (public.has_business_permission(owner_id, 'reports'));

-- Important: this migration does not change EXECUTE grants or the bodies of
-- post_om_invoice / get_om_financial_reports. Review those SECURITY DEFINER
-- functions separately before enabling employee access to their RPC endpoints.
