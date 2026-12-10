-- LekhaNova: correct Net Profit sign while preserving manual voucher reporting.
-- Apply after 20261203_login_voucher_repair.sql and the voucher tables exist.
-- Legacy invoice/transaction journals remain the source for those workflows;
-- this UNION adds only separate posted manual voucher lines and never reposts them.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_om_financial_reports()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  v_owner uuid := auth.uid();
  v_tb jsonb;
  v_pnl jsonb;
  v_bs jsonb;
  v_debits numeric(14,2);
  v_credits numeric(14,2);
  v_profit numeric(14,2);
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- Trial Balance: combine existing journals and posted manual vouchers once.
  WITH all_lines AS (
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.journal_entry_lines l
    WHERE l.owner_id = v_owner
    UNION ALL
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.accounting_voucher_lines l
    JOIN public.accounting_vouchers v
      ON v.id = l.voucher_id AND v.owner_id = l.owner_id
    WHERE l.owner_id = v_owner AND v.status = 'posted'
  )
  SELECT
    COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb),
    COALESCE(SUM(x.debit), 0),
    COALESCE(SUM(x.credit), 0)
  INTO v_tb, v_debits, v_credits
  FROM (
    SELECT
      a.account_code,
      a.account_name,
      a.account_type,
      ROUND(COALESCE(SUM(l.debit), 0), 2) AS debit,
      ROUND(COALESCE(SUM(l.credit), 0), 2) AS credit,
      ROUND(COALESCE(SUM(l.debit - l.credit), 0), 2) AS net_debit
    FROM public.accounts a
    LEFT JOIN all_lines l
      ON l.account_id = a.id AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  -- Net profit: income less expenses.
  WITH all_lines AS (
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.journal_entry_lines l
    WHERE l.owner_id = v_owner
    UNION ALL
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.accounting_voucher_lines l
    JOIN public.accounting_vouchers v
      ON v.id = l.voucher_id AND v.owner_id = l.owner_id
    WHERE l.owner_id = v_owner AND v.status = 'posted'
  )
  SELECT COALESCE(SUM(
    CASE
      WHEN a.account_type = 'income' THEN l.credit - l.debit
      WHEN a.account_type = 'expense' THEN -(l.debit - l.credit)
      ELSE 0
    END
  ), 0)
  INTO v_profit
  FROM public.accounts a
  JOIN all_lines l
    ON l.account_id = a.id AND l.owner_id = v_owner
  WHERE a.owner_id = v_owner
    AND a.account_type IN ('income', 'expense');

  -- Profit & Loss rows.
  WITH all_lines AS (
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.journal_entry_lines l
    WHERE l.owner_id = v_owner
    UNION ALL
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.accounting_voucher_lines l
    JOIN public.accounting_vouchers v
      ON v.id = l.voucher_id AND v.owner_id = l.owner_id
    WHERE l.owner_id = v_owner AND v.status = 'posted'
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb)
  INTO v_pnl
  FROM (
    SELECT
      a.account_code,
      a.account_name,
      a.account_type,
      ROUND(COALESCE(SUM(
        CASE
          WHEN a.account_type = 'income' THEN l.credit - l.debit
          ELSE l.debit - l.credit
        END
      ), 0), 2) AS amount
    FROM public.accounts a
    LEFT JOIN all_lines l
      ON l.account_id = a.id AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
      AND a.account_type IN ('income', 'expense')
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  -- Balance Sheet rows.
  WITH all_lines AS (
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.journal_entry_lines l
    WHERE l.owner_id = v_owner
    UNION ALL
    SELECT l.owner_id, l.account_id, l.debit, l.credit
    FROM public.accounting_voucher_lines l
    JOIN public.accounting_vouchers v
      ON v.id = l.voucher_id AND v.owner_id = l.owner_id
    WHERE l.owner_id = v_owner AND v.status = 'posted'
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_code), '[]'::jsonb)
  INTO v_bs
  FROM (
    SELECT
      a.account_code,
      a.account_name,
      a.account_type,
      ROUND(COALESCE(SUM(
        CASE
          WHEN a.account_type = 'asset' THEN l.debit - l.credit
          WHEN a.account_type IN ('liability', 'equity') THEN l.credit - l.debit
          ELSE 0
        END
      ), 0), 2) AS amount
    FROM public.accounts a
    LEFT JOIN all_lines l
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

GRANT EXECUTE ON FUNCTION public.get_om_financial_reports() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
