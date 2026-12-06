-- Audited, permission-checked stock adjustments. Separate from invoice history.
CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  adjustment_type text NOT NULL CHECK (adjustment_type IN ('increase','decrease')),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  adjustment_date date NOT NULL DEFAULT CURRENT_DATE,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_adjustments_owner_date_idx ON public.stock_adjustments(owner_id, adjustment_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS stock_adjustments_product_idx ON public.stock_adjustments(owner_id, product_id, created_at DESC);
ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_adjustments_authorized_read ON public.stock_adjustments;
CREATE POLICY stock_adjustments_authorized_read ON public.stock_adjustments FOR SELECT TO authenticated
USING (public.has_business_permission(owner_id, 'stock'));
REVOKE ALL ON public.stock_adjustments FROM anon, authenticated;
GRANT SELECT ON public.stock_adjustments TO authenticated;
CREATE OR REPLACE FUNCTION public.create_om_stock_adjustment(
  p_owner_id uuid, p_product_id uuid, p_adjustment_type text,
  p_quantity numeric, p_reason text, p_adjustment_date date
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_product public.products%rowtype;
  v_old_stock numeric(14,3);
  v_new_stock numeric(14,3);
  v_adjustment_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT public.has_business_permission(p_owner_id, 'stock') THEN RAISE EXCEPTION 'You do not have permission to adjust stock'; END IF;
  IF p_adjustment_type NOT IN ('increase','decrease') OR p_quantity IS NULL OR p_quantity <= 0
     OR p_quantity <> round(p_quantity, 3) OR p_adjustment_date IS NULL
     OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Valid adjustment type, quantity, date and reason are required';
  END IF;
  SELECT * INTO v_product FROM public.products WHERE id=p_product_id AND owner_id=p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found for this business'; END IF;
  v_old_stock := coalesce(v_product.current_stock, v_product.opening_stock, 0);
  v_new_stock := v_old_stock + CASE WHEN p_adjustment_type='increase' THEN p_quantity ELSE -p_quantity END;
  IF v_new_stock < 0 THEN RAISE EXCEPTION 'Stock cannot become negative. Available: %, requested: %', v_old_stock, p_quantity; END IF;
  UPDATE public.products SET current_stock=v_new_stock WHERE id=p_product_id AND owner_id=p_owner_id;
  INSERT INTO public.stock_adjustments(owner_id,product_id,adjustment_type,quantity,reason,adjustment_date,created_by)
  VALUES(p_owner_id,p_product_id,p_adjustment_type,p_quantity,trim(p_reason),p_adjustment_date,auth.uid())
  RETURNING id INTO v_adjustment_id;
  RETURN jsonb_build_object('adjustment_id',v_adjustment_id,'product_id',p_product_id,'previous_stock',v_old_stock,'current_stock',v_new_stock,'status','posted');
END;
$$;
REVOKE ALL ON FUNCTION public.create_om_stock_adjustment(uuid,uuid,text,numeric,text,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_om_stock_adjustment(uuid,uuid,text,numeric,text,date) TO authenticated;
NOTIFY pgrst, 'reload schema';
