-- OM TRADERS: Correct COGS and inventory journal valuation
-- Run AFTER 20261130_double_entry_accounting.sql.
-- Rebuilds only the COGS/Inventory lines on posted sales journals.
-- Uses weighted-average posted purchase cost up to the sale invoice date,
-- falling back to the product master purchase_rate when no purchase exists.

CREATE OR REPLACE FUNCTION public.refresh_om_sale_cogs(p_invoice_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.invoices%ROWTYPE;
  v_entry uuid;
  v_cogs uuid;
  v_inventory uuid;
  v_cost numeric(14,2);
BEGIN
  SELECT *
  INTO v_inv
  FROM public.invoices
  WHERE id = p_invoice_id
    AND status = 'posted'
    AND invoice_type = 'sale';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT id INTO v_entry
  FROM public.journal_entries
  WHERE owner_id = v_inv.owner_id
    AND source_type = 'invoice'
    AND source_id = v_inv.id;

  IF v_entry IS NULL THEN
    RETURN;
  END IF;

  SELECT id INTO v_cogs
  FROM public.accounts
  WHERE owner_id = v_inv.owner_id AND account_code = '5000';

  SELECT id INTO v_inventory
  FROM public.accounts
  WHERE owner_id = v_inv.owner_id AND account_code = '1200';

  IF v_cogs IS NULL OR v_inventory IS NULL THEN
    RAISE EXCEPTION 'COGS or Inventory account is missing for owner %', v_inv.owner_id;
  END IF;

  -- Remove only the previous COGS/Inventory valuation lines for this sale.
  DELETE FROM public.journal_entry_lines
  WHERE journal_entry_id = v_entry
    AND account_id IN (v_cogs, v_inventory);

  -- Weighted average of posted purchases dated on/before the sale.
  -- No created_at cutoff: a purchase bill may be entered later on the same day.
  SELECT ROUND(COALESCE(SUM(
    ii.quantity * COALESCE(
      (
        SELECT SUM(pi.quantity * pi.rate) /
               NULLIF(SUM(pi.quantity), 0)
        FROM public.invoice_items pi
        JOIN public.invoices pinv ON pinv.id = pi.invoice_id
        WHERE pi.product_id = ii.product_id
          AND pinv.owner_id = v_inv.owner_id
          AND pinv.invoice_type = 'purchase'
          AND pinv.status = 'posted'
          AND pinv.invoice_date <= v_inv.invoice_date
      ),
      p.purchase_rate,
      0
    )
  ), 0), 2)
  INTO v_cost
  FROM public.invoice_items ii
  LEFT JOIN public.products p
    ON p.id = ii.product_id
   AND p.owner_id = v_inv.owner_id
  WHERE ii.invoice_id = v_inv.id;

  IF v_cost > 0 THEN
    INSERT INTO public.journal_entry_lines(
      owner_id, journal_entry_id, account_id, debit, memo
    )
    VALUES(
      v_inv.owner_id, v_entry, v_cogs, v_cost,
      'COGS at weighted-average posted purchase cost'
    );

    INSERT INTO public.journal_entry_lines(
      owner_id, journal_entry_id, account_id, credit, memo
    )
    VALUES(
      v_inv.owner_id, v_entry, v_inventory, v_cost,
      'Inventory issued at weighted-average purchase cost'
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_om_sale_cogs(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.om_refresh_sale_cogs_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status
     AND NEW.status = 'posted'
     AND NEW.invoice_type = 'sale' THEN
    PERFORM public.refresh_om_sale_cogs(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.om_refresh_sale_cogs_trigger() FROM PUBLIC;

DROP TRIGGER IF EXISTS zz_om_invoice_cogs_refresh_after_post
ON public.invoices;

-- zz_ prefix ensures this AFTER trigger runs after om_invoice_journal_after_post.
CREATE TRIGGER zz_om_invoice_cogs_refresh_after_post
AFTER UPDATE OF status ON public.invoices
FOR EACH ROW
EXECUTE FUNCTION public.om_refresh_sale_cogs_trigger();

-- Repair all existing posted sales invoices (safe to run again).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id
    FROM public.invoices
    WHERE status = 'posted'
      AND invoice_type = 'sale'
  LOOP
    PERFORM public.refresh_om_sale_cogs(r.id);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_om_financial_reports()
TO authenticated;
