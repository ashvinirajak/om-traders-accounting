-- Employee-safe atomic invoice draft creation and permission-scoped reads.
CREATE OR REPLACE FUNCTION public.create_om_invoice_draft(
 p_owner_id uuid,p_invoice_no text,p_invoice_type text,p_party_id uuid,p_invoice_date date,
 p_discount numeric,p_notes text,p_lines jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
 v_invoice_id uuid; v_line jsonb; v_pid uuid; v_qty numeric(14,3); v_rate numeric(14,2);
 v_gst numeric(7,3); v_amount numeric(14,2); v_name text; v_subtotal numeric(14,2):=0;
 v_tax numeric(14,2):=0; v_discount numeric(14,2); v_line_discount numeric(14,2);
 v_allocated numeric(14,2):=0; v_cumulative numeric(14,2):=0; v_idx integer:=0; v_count integer;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF p_owner_id IS NULL OR p_invoice_type NOT IN ('sale','purchase') THEN RAISE EXCEPTION 'Invalid business or invoice type'; END IF;
 IF (p_invoice_type='sale' AND NOT public.has_business_permission(p_owner_id,'sales'))
 OR (p_invoice_type='purchase' AND NOT public.has_business_permission(p_owner_id,'purchase')) THEN RAISE EXCEPTION 'Invoice permission denied'; END IF;
 IF p_invoice_no IS NULL OR length(trim(p_invoice_no))=0 OR length(trim(p_invoice_no))>50 OR p_invoice_date IS NULL THEN RAISE EXCEPTION 'Invoice number and date are required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.parties p WHERE p.id=p_party_id AND p.owner_id=p_owner_id) THEN RAISE EXCEPTION 'Party not found for this business'; END IF;
 IF p_lines IS NULL OR jsonb_typeof(p_lines)<>'array' THEN RAISE EXCEPTION 'Invoice items are required'; END IF;
 SELECT jsonb_array_length(p_lines) INTO v_count;
 IF v_count<1 OR v_count>100 THEN RAISE EXCEPTION 'Invoice must contain 1 to 100 items'; END IF;
 v_discount:=round(coalesce(p_discount,0),2);
 IF v_discount<0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;

 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
  v_pid:=(v_line->>'product_id')::uuid; v_qty:=(v_line->>'quantity')::numeric;
  v_rate:=(v_line->>'rate')::numeric; v_gst:=coalesce((v_line->>'gst_percent')::numeric,0);
  IF v_pid IS NULL OR v_qty IS NULL OR v_qty<=0 OR v_rate IS NULL OR v_rate<0 OR v_gst<0 OR v_gst>100 THEN RAISE EXCEPTION 'Invalid product, quantity, rate or GST'; END IF;
  SELECT p.name INTO v_name FROM public.products p WHERE p.id=v_pid AND p.owner_id=p_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product does not belong to this business'; END IF;
  v_subtotal:=v_subtotal+round(v_qty*v_rate,2);
 END LOOP;
 v_subtotal:=round(v_subtotal,2);
 IF v_discount>v_subtotal THEN RAISE EXCEPTION 'Discount cannot exceed subtotal'; END IF;

 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
  v_idx:=v_idx+1; v_qty:=(v_line->>'quantity')::numeric; v_rate:=(v_line->>'rate')::numeric;
  v_gst:=coalesce((v_line->>'gst_percent')::numeric,0); v_amount:=round(v_qty*v_rate,2);
  v_cumulative:=v_cumulative+v_amount;
  IF v_idx=v_count THEN v_line_discount:=round(v_discount-v_allocated,2);
  ELSE v_line_discount:=round(v_discount*v_cumulative/nullif(v_subtotal,0),2)-v_allocated; END IF;
  v_allocated:=v_allocated+v_line_discount;
  v_tax:=v_tax+round(greatest(0,v_amount-v_line_discount)*v_gst/100,2);
 END LOOP;
 v_tax:=round(v_tax,2);
 INSERT INTO public.invoices(owner_id,invoice_no,invoice_type,party_id,invoice_date,subtotal,tax_amount,discount,total_amount,status,notes)
 VALUES(p_owner_id,trim(p_invoice_no),p_invoice_type,p_party_id,p_invoice_date,v_subtotal,v_tax,v_discount,
 round(greatest(0,v_subtotal+v_tax-v_discount),2),'draft',nullif(trim(coalesce(p_notes,'')),''))
 RETURNING id INTO v_invoice_id;
 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
  v_pid:=(v_line->>'product_id')::uuid; v_qty:=(v_line->>'quantity')::numeric; v_rate:=(v_line->>'rate')::numeric;
  v_gst:=coalesce((v_line->>'gst_percent')::numeric,0);
  SELECT p.name INTO v_name FROM public.products p WHERE p.id=v_pid AND p.owner_id=p_owner_id;
  INSERT INTO public.invoice_items(owner_id,invoice_id,product_id,description,quantity,rate,gst_percent,amount)
  VALUES(p_owner_id,v_invoice_id,v_pid,v_name,v_qty,v_rate,v_gst,round(v_qty*v_rate,2));
 END LOOP;
 RETURN jsonb_build_object('invoice_id',v_invoice_id,'invoice_no',trim(p_invoice_no),'status','draft',
 'subtotal',v_subtotal,'tax_amount',v_tax,'discount',v_discount,'total_amount',round(greatest(0,v_subtotal+v_tax-v_discount),2),'items',v_count);
END;$function$;

REVOKE ALL ON FUNCTION public.create_om_invoice_draft(uuid,text,text,uuid,date,numeric,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_om_invoice_draft(uuid,text,text,uuid,date,numeric,text,jsonb) TO authenticated;

DROP POLICY IF EXISTS business_members_parties_read_for_vouchers ON public.parties;
CREATE POLICY business_members_parties_read_for_vouchers ON public.parties FOR SELECT TO authenticated
USING(public.has_business_permission(owner_id,'parties') OR public.has_business_permission(owner_id,'sales') OR public.has_business_permission(owner_id,'purchase'));
DROP POLICY IF EXISTS business_members_products_read_for_vouchers ON public.products;
CREATE POLICY business_members_products_read_for_vouchers ON public.products FOR SELECT TO authenticated
USING(public.has_business_permission(owner_id,'stock') OR public.has_business_permission(owner_id,'sales') OR public.has_business_permission(owner_id,'purchase'));
DROP POLICY IF EXISTS business_members_invoices_read ON public.invoices;
CREATE POLICY business_members_invoices_read ON public.invoices FOR SELECT TO authenticated
USING(CASE invoice_type WHEN 'sale' THEN public.has_business_permission(owner_id,'sales') WHEN 'purchase' THEN public.has_business_permission(owner_id,'purchase') ELSE false END);
DROP POLICY IF EXISTS business_members_invoice_items_read ON public.invoice_items;
CREATE POLICY business_members_invoice_items_read ON public.invoice_items FOR SELECT TO authenticated
USING(EXISTS(SELECT 1 FROM public.invoices i WHERE i.id=invoice_items.invoice_id AND i.owner_id=invoice_items.owner_id
 AND CASE i.invoice_type WHEN 'sale' THEN public.has_business_permission(i.owner_id,'sales') WHEN 'purchase' THEN public.has_business_permission(i.owner_id,'purchase') ELSE false END));
DROP POLICY IF EXISTS business_members_business_profile_read ON public.businesses;
CREATE POLICY business_members_business_profile_read ON public.businesses FOR SELECT TO authenticated
USING(public.has_business_permission(owner_id,'sales') OR public.has_business_permission(owner_id,'purchase') OR public.has_business_permission(owner_id,'reports'));

-- Disabled employee/admin memberships must not retain member-management access.
CREATE OR REPLACE FUNCTION public.is_business_admin(business_owner uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.owner_id = business_owner
      AND bm.user_id = (SELECT auth.uid())
      AND bm.role = 'admin'
      AND bm.is_active IS TRUE
  );
$function$;
REVOKE ALL ON FUNCTION public.is_business_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_business_admin(uuid) TO authenticated;
