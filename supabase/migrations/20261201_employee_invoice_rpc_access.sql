-- OM TRADERS: employee-safe invoice posting and read access
-- Additive migration. Does not rewrite or delete existing accounting data.
-- Apply this file in Supabase SQL Editor after the existing member-permissions migration.

-- Sales/Purchase employees need to READ the master lists to prepare invoices.
-- Existing ALL policies still restrict party/product writes to their own permissions.
DROP POLICY IF EXISTS business_members_parties_read_for_vouchers ON public.parties;
CREATE POLICY business_members_parties_read_for_vouchers
ON public.parties
FOR SELECT
TO authenticated
USING (
  public.has_business_permission(owner_id, 'parties')
  OR public.has_business_permission(owner_id, 'sales')
  OR public.has_business_permission(owner_id, 'purchase')
);

DROP POLICY IF EXISTS business_members_products_read_for_vouchers ON public.products;
CREATE POLICY business_members_products_read_for_vouchers
ON public.products
FOR SELECT
TO authenticated
USING (
  public.has_business_permission(owner_id, 'stock')
  OR public.has_business_permission(owner_id, 'sales')
  OR public.has_business_permission(owner_id, 'purchase')
);

-- Post invoices for the business owner identified by business_members.
-- SECURITY DEFINER is required because stock/journal rows belong to owner_id,
-- while auth.uid() is the employee. Every requested operation is permission-checked.
CREATE OR REPLACE FUNCTION public.post_om_invoice(p_invoice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_invoice public.invoices%ROWTYPE;
  v_item record;
  v_stock numeric(14,3);
  v_items integer := 0;
  v_permission text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or access denied';
  END IF;

  v_permission := CASE v_invoice.invoice_type
    WHEN 'sale' THEN 'sales'
    WHEN 'purchase' THEN 'purchase'
    ELSE NULL
  END;

  IF v_permission IS NULL THEN
    RAISE EXCEPTION 'Unsupported invoice type';
  END IF;

  IF NOT public.has_business_permission(v_invoice.owner_id, v_permission) THEN
    RAISE EXCEPTION 'You do not have permission to post this invoice';
  END IF;

  IF v_invoice.status <> 'draft' THEN
    RAISE EXCEPTION 'Only Draft invoices can be posted';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parties p
    WHERE p.id = v_invoice.party_id
      AND p.owner_id = v_invoice.owner_id
  ) THEN
    RAISE EXCEPTION 'Party not found for this business';
  END IF;

  FOR v_item IN
    SELECT ii.id, ii.product_id, ii.quantity
    FROM public.invoice_items ii
    WHERE ii.invoice_id = v_invoice.id
      AND ii.owner_id = v_invoice.owner_id
    ORDER BY ii.product_id, ii.id
  LOOP
    v_items := v_items + 1;

    IF v_item.quantity IS NULL OR v_item.quantity <= 0 THEN
      RAISE EXCEPTION 'Invoice contains an invalid quantity';
    END IF;

    SELECT p.current_stock
    INTO v_stock
    FROM public.products p
    WHERE p.id = v_item.product_id
      AND p.owner_id = v_invoice.owner_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A product in this invoice was not found';
    END IF;

    IF v_invoice.invoice_type = 'sale' AND v_stock < v_item.quantity THEN
      RAISE EXCEPTION 'Insufficient stock for product. Available: %, required: %',
        v_stock, v_item.quantity;
    END IF;

    UPDATE public.products
    SET current_stock = CASE
      WHEN v_invoice.invoice_type = 'sale'
        THEN current_stock - v_item.quantity
      ELSE current_stock + v_item.quantity
    END
    WHERE id = v_item.product_id
      AND owner_id = v_invoice.owner_id;

    INSERT INTO public.stock_movements
      (owner_id, product_id, invoice_id, invoice_item_id, movement_type, quantity)
    VALUES
      (v_invoice.owner_id, v_item.product_id, v_invoice.id, v_item.id,
       v_invoice.invoice_type, v_item.quantity);
  END LOOP;

  IF v_items = 0 THEN
    RAISE EXCEPTION 'Cannot post an invoice without at least one item';
  END IF;

  UPDATE public.invoices
  SET status = 'posted'
  WHERE id = v_invoice.id
    AND owner_id = v_invoice.owner_id;

  RETURN jsonb_build_object(
    'invoice_id', v_invoice.id,
    'invoice_no', v_invoice.invoice_no,
    'status', 'posted',
    'stock_lines', v_items
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.post_om_invoice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.post_om_invoice(uuid) TO authenticated;

-- The report RPC must resolve the same business owner as the browser app.
-- Keep SECURITY INVOKER so the member's read-only RLS policies remain active.
CREATE OR REPLACE FUNCTION public.get_om_financial_reports()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_owner uuid;
  v_tb jsonb;
  v_pnl jsonb;
  v_bs jsonb;
  v_debits numeric(14,2);
  v_credits numeric(14,2);
  v_profit numeric(14,2);
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT bm.owner_id
  INTO v_owner
  FROM public.business_members bm
  WHERE bm.user_id = auth.uid();

  IF v_owner IS NULL THEN
    v_owner := auth.uid();
  END IF;

  IF NOT public.has_business_permission(v_owner, 'reports') THEN
    RAISE EXCEPTION 'You do not have permission to view accounting reports';
  END IF;

  SELECT
    COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb),
    COALESCE(SUM(x.debit), 0),
    COALESCE(SUM(x.credit), 0)
  INTO v_tb, v_debits, v_credits
  FROM (
    SELECT a.account_code, a.account_name, a.account_type,
      ROUND(COALESCE(SUM(l.debit), 0), 2) AS debit,
      ROUND(COALESCE(SUM(l.credit), 0), 2) AS credit,
      ROUND(COALESCE(SUM(l.debit - l.credit), 0), 2) AS net_debit
    FROM public.accounts a
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  SELECT COALESCE(SUM(
    CASE
      WHEN a.account_type = 'income' THEN l.credit - l.debit
      WHEN a.account_type = 'expense' THEN -(l.debit - l.credit)
      ELSE 0
    END
  ), 0)
  INTO v_profit
  FROM public.accounts a
  JOIN public.journal_entry_lines l
    ON l.account_id = a.id AND l.owner_id = v_owner
  WHERE a.owner_id = v_owner
    AND a.account_type IN ('income', 'expense');

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb)
  INTO v_pnl
  FROM (
    SELECT a.account_code, a.account_name, a.account_type,
      ROUND(COALESCE(SUM(
        CASE WHEN a.account_type = 'income' THEN l.credit - l.debit
             ELSE l.debit - l.credit END
      ), 0), 2) AS amount
    FROM public.accounts a
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
      AND a.account_type IN ('income', 'expense')
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb)
  INTO v_bs
  FROM (
    SELECT a.account_code, a.account_name, a.account_type,
      ROUND(COALESCE(SUM(
        CASE
          WHEN a.account_type = 'asset' THEN l.debit - l.credit
          WHEN a.account_type IN ('liability', 'equity') THEN l.credit - l.debit
          ELSE 0
        END
      ), 0), 2) AS amount
    FROM public.accounts a
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
      AND a.account_type IN ('asset', 'liability', 'equity')
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  IF ABS(v_profit) > 0.005 THEN
    v_bs := v_bs || jsonb_build_array(jsonb_build_object(
      'account_code', '3900',
      'account_name', 'Current Period Profit',
      'account_type', 'equity',
      'amount', ROUND(v_profit, 2)
    ));
  END IF;

  RETURN jsonb_build_object(
    'trial_balance', v_tb,
    'profit_and_loss', v_pnl,
    'balance_sheet', v_bs,
    'totals', jsonb_build_object(
      'debits', ROUND(v_debits, 2),
      'credits', ROUND(v_credits, 2),
      'net_profit', ROUND(v_profit, 2)
    ),
    'is_balanced', ABS(v_debits - v_credits) < 0.01
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_om_financial_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_om_financial_reports() TO authenticated;
