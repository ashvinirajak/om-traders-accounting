-- Read-only stock movement history for authorized business members.
-- Existing owner-only ALL policy remains unchanged.
DROP POLICY IF EXISTS stock_movements_business_read ON public.stock_movements;
CREATE POLICY stock_movements_business_read
ON public.stock_movements
FOR SELECT
TO authenticated
USING (
  public.has_business_permission(owner_id, 'stock')
  OR public.has_business_permission(owner_id, 'sales')
  OR public.has_business_permission(owner_id, 'purchase')
);
