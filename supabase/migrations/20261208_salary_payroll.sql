-- LekhaNova Salary & Payroll. Additive owner-scoped tables only.
BEGIN;
CREATE TABLE IF NOT EXISTS public.payroll_employees (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 employee_code text NOT NULL CHECK(length(trim(employee_code)) BETWEEN 1 AND 24),
 full_name text NOT NULL CHECK(length(trim(full_name)) BETWEEN 1 AND 120),
 designation text, joining_date date,
 monthly_basic numeric(14,2) NOT NULL DEFAULT 0 CHECK(monthly_basic>=0),
 monthly_hra numeric(14,2) NOT NULL DEFAULT 0 CHECK(monthly_hra>=0),
 monthly_allowances numeric(14,2) NOT NULL DEFAULT 0 CHECK(monthly_allowances>=0),
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,employee_code)
);
CREATE TABLE IF NOT EXISTS public.payroll_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 pay_month date NOT NULL CHECK(EXTRACT(DAY FROM pay_month)=1),
 working_days integer NOT NULL CHECK(working_days BETWEEN 1 AND 31),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','paid')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,pay_month)
);
CREATE TABLE IF NOT EXISTS public.payroll_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 payroll_run_id uuid NOT NULL REFERENCES public.payroll_runs(id) ON DELETE CASCADE,
 payroll_employee_id uuid NOT NULL REFERENCES public.payroll_employees(id) ON DELETE RESTRICT,
 employee_code text NOT NULL, employee_name text NOT NULL, designation text,
 paid_days numeric(5,2) NOT NULL DEFAULT 0 CHECK(paid_days BETWEEN 0 AND 31),
 full_month_basic numeric(14,2) NOT NULL DEFAULT 0 CHECK(full_month_basic>=0),
 full_month_hra numeric(14,2) NOT NULL DEFAULT 0 CHECK(full_month_hra>=0),
 full_month_allowances numeric(14,2) NOT NULL DEFAULT 0 CHECK(full_month_allowances>=0),
 basic_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(basic_amount>=0),
 hra_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(hra_amount>=0),
 allowances_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(allowances_amount>=0),
 pf_deduction numeric(14,2) NOT NULL DEFAULT 0 CHECK(pf_deduction>=0),
 esi_deduction numeric(14,2) NOT NULL DEFAULT 0 CHECK(esi_deduction>=0),
 professional_tax numeric(14,2) NOT NULL DEFAULT 0 CHECK(professional_tax>=0),
 tds_deduction numeric(14,2) NOT NULL DEFAULT 0 CHECK(tds_deduction>=0),
 other_deduction numeric(14,2) NOT NULL DEFAULT 0 CHECK(other_deduction>=0),
 net_salary numeric(14,2) NOT NULL DEFAULT 0 CHECK(net_salary>=0),
 payment_status text NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid')),
 paid_on date, payment_mode text NOT NULL DEFAULT 'Bank' CHECK(payment_mode IN ('Bank','Cash','UPI')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(payroll_run_id,payroll_employee_id)
);
CREATE INDEX IF NOT EXISTS payroll_employees_owner_active_idx ON public.payroll_employees(owner_id,is_active);
CREATE INDEX IF NOT EXISTS payroll_runs_owner_month_idx ON public.payroll_runs(owner_id,pay_month DESC);
CREATE INDEX IF NOT EXISTS payroll_items_owner_run_idx ON public.payroll_items(owner_id,payroll_run_id);
ALTER TABLE public.payroll_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_employees_owner_all ON public.payroll_employees;
CREATE POLICY payroll_employees_owner_all ON public.payroll_employees FOR ALL TO authenticated USING(owner_id=(SELECT auth.uid())) WITH CHECK(owner_id=(SELECT auth.uid()));
DROP POLICY IF EXISTS payroll_runs_owner_all ON public.payroll_runs;
CREATE POLICY payroll_runs_owner_all ON public.payroll_runs FOR ALL TO authenticated USING(owner_id=(SELECT auth.uid())) WITH CHECK(owner_id=(SELECT auth.uid()));
DROP POLICY IF EXISTS payroll_items_owner_all ON public.payroll_items;
CREATE POLICY payroll_items_owner_all ON public.payroll_items FOR ALL TO authenticated
 USING(owner_id=(SELECT auth.uid()))
 WITH CHECK(owner_id=(SELECT auth.uid())
  AND EXISTS(SELECT 1 FROM public.payroll_runs r WHERE r.id=payroll_run_id AND r.owner_id=(SELECT auth.uid()))
  AND EXISTS(SELECT 1 FROM public.payroll_employees e WHERE e.id=payroll_employee_id AND e.owner_id=(SELECT auth.uid())));
GRANT SELECT,INSERT,UPDATE,DELETE ON public.payroll_employees TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.payroll_runs TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.payroll_items TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
