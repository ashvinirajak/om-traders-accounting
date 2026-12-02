-- OM TRADERS: include purchase invoice discounts in weighted-average COGS.
-- Apply after 20261130_fix_cogs_valuation.sql.
-- Rebuilds only COGS/Inventory lines for posted sales; all other journal lines
-- and source accounting records are preserved. Safe to re-run.

CREATE OR REPLACE FUNCTION public.refresh_om_sale_cogs(p_invoice_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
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

  DELETE FROM public.journal_entry_lines
  WHERE journal_entry_id = v_entry
    AND account_id IN (v_cogs, v_inventory);

  -- Average purchase cost is based on each posted purchase line after its
  -- proportional share of the invoice-level discount has been deducted.
  SELECT ROUND(COALESCE(SUM(
    ii.quantity * COALESCE(
      (
        SELECT SUM(
          GREATEST(
            0,
            COALESCE(pi.amount, pi.quantity * pi.rate)
            - CASE
                WHEN COALESCE(pinv.subtotal, 0) > 0
                THEN COALESCE(pinv.discount, 0)
                     * COALESCE(pi.amount, pi.quantity * pi.rate)
                     / pinv.subtotal
                ELSE 0
              END
          )
        ) / NULLIF(SUM(pi.quantity), 0)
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
      'COGS at discount-adjusted weighted-average purchase cost'
    );

    INSERT INTO public.journal_entry_lines(
      owner_id, journal_entry_id, account_id, credit, memo
    )
    VALUES(
      v_inv.owner_id, v_entry, v_inventory, v_cost,
      'Inventory issued at discount-adjusted weighted-average purchase cost'
    );
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.refresh_om_sale_cogs(uuid) FROM PUBLIC;

-- Keep the existing posting trigger; it calls the replaced function above.
-- Recalculate existing posted sales invoices idempotently.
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
