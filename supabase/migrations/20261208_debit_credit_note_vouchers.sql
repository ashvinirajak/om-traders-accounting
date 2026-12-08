-- Extend the single double-entry voucher workflow with Debit Note and Credit Note.
BEGIN;

ALTER TABLE public.accounting_vouchers
  DROP CONSTRAINT IF EXISTS accounting_vouchers_voucher_type_check;
ALTER TABLE public.accounting_vouchers
  ADD CONSTRAINT accounting_vouchers_voucher_type_check
  CHECK (voucher_type = ANY (ARRAY[
    'journal'::text, 'contra'::text, 'payment'::text, 'receipt'::text,
    'debit_note'::text, 'credit_note'::text
  ]));

CREATE OR REPLACE FUNCTION public.create_om_accounting_voucher(
  p_owner_id uuid, p_voucher_no text, p_voucher_type text,
  p_voucher_date date, p_narration text, p_lines jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_voucher_id uuid;
  v_debit numeric(14,2);
  v_credit numeric(14,2);
  v_count integer;
  v_line jsonb;
  v_account_id uuid;
  v_line_debit numeric(14,2);
  v_line_credit numeric(14,2);
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT public.has_business_permission(p_owner_id, 'vouchers') THEN
    RAISE EXCEPTION 'You do not have permission to create accounting vouchers';
  END IF;
  IF p_voucher_type NOT IN ('journal','contra','payment','receipt','debit_note','credit_note') THEN
    RAISE EXCEPTION 'Invalid voucher type';
  END IF;
  IF p_voucher_no IS NULL OR length(trim(p_voucher_no)) = 0 OR length(trim(p_voucher_no)) > 50 THEN
    RAISE EXCEPTION 'Voucher number is required (maximum 50 characters)';
  END IF;
  IF p_voucher_date IS NULL THEN RAISE EXCEPTION 'Voucher date is required'; END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'At least two voucher lines are required';
  END IF;
  SELECT COUNT(*), COALESCE(SUM((x->>'debit')::numeric),0), COALESCE(SUM((x->>'credit')::numeric),0)
    INTO v_count,v_debit,v_credit FROM jsonb_array_elements(p_lines) x;
  IF v_count < 2 OR v_debit <= 0 OR abs(v_debit-v_credit) >= 0.01 THEN
    RAISE EXCEPTION 'Voucher is not balanced: debit and credit must match';
  END IF;
  INSERT INTO public.accounting_vouchers
    (owner_id,voucher_no,voucher_type,voucher_date,narration,total_debit,total_credit,created_by)
  VALUES
    (p_owner_id,trim(p_voucher_no),p_voucher_type,p_voucher_date,
     nullif(trim(coalesce(p_narration,'')),''),round(v_debit,2),round(v_credit,2),v_user)
  RETURNING id INTO v_voucher_id;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_account_id := (v_line->>'account_id')::uuid;
    v_line_debit := round(coalesce((v_line->>'debit')::numeric,0),2);
    v_line_credit := round(coalesce((v_line->>'credit')::numeric,0),2);
    IF v_account_id IS NULL OR v_line_debit < 0 OR v_line_credit < 0
      OR (v_line_debit > 0 AND v_line_credit > 0)
      OR (v_line_debit = 0 AND v_line_credit = 0) THEN
      RAISE EXCEPTION 'Each line must have one ledger and either debit or credit';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id=v_account_id AND a.owner_id=p_owner_id) THEN
      RAISE EXCEPTION 'Ledger does not belong to this business';
    END IF;
    INSERT INTO public.accounting_voucher_lines(owner_id,voucher_id,account_id,debit,credit,memo)
    VALUES(p_owner_id,v_voucher_id,v_account_id,v_line_debit,v_line_credit,
      nullif(trim(coalesce(v_line->>'memo','')),''));
  END LOOP;
  RETURN jsonb_build_object('voucher_id',v_voucher_id,'voucher_no',trim(p_voucher_no),
    'voucher_type',p_voucher_type,'status','posted',
    'total_debit',round(v_debit,2),'total_credit',round(v_credit,2));
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_om_accounting_voucher(
  p_voucher_id uuid, p_owner_id uuid, p_voucher_no text, p_voucher_type text,
  p_voucher_date date, p_narration text, p_lines jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_v public.accounting_vouchers%rowtype;
  v_debit numeric(14,2);
  v_credit numeric(14,2);
  v_count integer;
  v_line jsonb;
  v_account uuid;
  v_d numeric(14,2);
  v_c numeric(14,2);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_v FROM public.accounting_vouchers
    WHERE id=p_voucher_id AND owner_id=p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher not found or access denied'; END IF;
  IF NOT public.has_business_permission(p_owner_id,'vouchers') THEN
    RAISE EXCEPTION 'You do not have permission to edit this voucher';
  END IF;
  IF p_voucher_type NOT IN ('journal','contra','payment','receipt','debit_note','credit_note')
    OR p_voucher_no IS NULL OR length(trim(p_voucher_no)) NOT BETWEEN 1 AND 50
    OR p_voucher_date IS NULL THEN
    RAISE EXCEPTION 'Valid voucher number, type and date are required';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines)<>'array' THEN
    RAISE EXCEPTION 'Voucher lines must be an array';
  END IF;
  SELECT count(*),
    coalesce(sum(round(coalesce((x->>'debit')::numeric,0),2)),0),
    coalesce(sum(round(coalesce((x->>'credit')::numeric,0),2)),0)
    INTO v_count,v_debit,v_credit FROM jsonb_array_elements(p_lines) x;
  IF v_count<2 OR v_debit<=0 OR abs(v_debit-v_credit)>=0.01 THEN
    RAISE EXCEPTION 'Voucher is not balanced: debit and credit must match';
  END IF;
  UPDATE public.accounting_vouchers
    SET voucher_no=trim(p_voucher_no),voucher_type=p_voucher_type,voucher_date=p_voucher_date,
      narration=nullif(trim(coalesce(p_narration,'')),''),total_debit=round(v_debit,2),
      total_credit=round(v_credit,2)
    WHERE id=p_voucher_id AND owner_id=p_owner_id;
  DELETE FROM public.accounting_voucher_lines WHERE voucher_id=p_voucher_id AND owner_id=p_owner_id;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_account := (v_line->>'account_id')::uuid;
    v_d := round(coalesce((v_line->>'debit')::numeric,0),2);
    v_c := round(coalesce((v_line->>'credit')::numeric,0),2);
    IF v_account IS NULL OR v_d<0 OR v_c<0 OR (v_d>0 AND v_c>0) OR (v_d=0 AND v_c=0) THEN
      RAISE EXCEPTION 'Each line must have one ledger and either debit or credit';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM public.accounts a WHERE a.id=v_account AND a.owner_id=p_owner_id) THEN
      RAISE EXCEPTION 'Ledger does not belong to this business';
    END IF;
    INSERT INTO public.accounting_voucher_lines(owner_id,voucher_id,account_id,debit,credit,memo)
      VALUES(p_owner_id,p_voucher_id,v_account,v_d,v_c,nullif(trim(coalesce(v_line->>'memo','')),''));
  END LOOP;
  RETURN jsonb_build_object('voucher_id',p_voucher_id,'voucher_no',trim(p_voucher_no),
    'voucher_type',p_voucher_type,'status','posted',
    'total_debit',round(v_debit,2),'total_credit',round(v_credit,2));
END;
$function$;

NOTIFY pgrst,'reload schema';
COMMIT;
