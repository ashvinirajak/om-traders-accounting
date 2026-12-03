-- AccuBooks: allow the business owner to add ledger masters.
-- Existing accounts, journals, vouchers and balances are not modified.
-- RLS remains enforced by the existing accounts_owner_all policy (owner_id = auth.uid()).
-- Employees cannot create ledgers for another owner's business.
BEGIN;
GRANT INSERT ON TABLE public.accounts TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
