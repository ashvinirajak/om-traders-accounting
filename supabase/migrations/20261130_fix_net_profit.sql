-- OM TRADERS: Fix net profit calculation (income minus expenses)
-- Run once in Supabase SQL Editor after the double-entry and COGS migrations.

CREATE OR REPLACE FUNCTION public.get_om_financial_reports()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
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
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id
     AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

  -- Profit = income balance minus expense balance.
  -- Expense balances must reduce profit, not increase it.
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
    ON l.account_id = a.id
   AND l.owner_id = v_owner
  WHERE a.owner_id = v_owner
    AND a.account_type IN ('income', 'expense');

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
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id
     AND l.owner_id = v_owner
    WHERE a.owner_id = v_owner
      AND a.account_type IN ('income', 'expense')
    GROUP BY a.id, a.account_code, a.account_name, a.account_type
  ) x;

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
    LEFT JOIN public.journal_entry_lines l
      ON l.account_id = a.id
     AND l.owner_id = v_owner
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
$$;

GRANT EXECUTE ON FUNCTION public.get_om_financial_reports() TO authenticated;
