-- OM TRADERS: allow each employee to resolve their own business membership.
-- Additive and idempotent. This does not grant employees access to other
-- employees' rows or permission to change membership assignments.

ALTER TABLE public.business_members ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON TABLE public.business_members TO authenticated;

DROP POLICY IF EXISTS business_members_self_or_owner_read
ON public.business_members;

CREATE POLICY business_members_self_or_owner_read
ON public.business_members
FOR SELECT
TO authenticated
USING (
  user_id = (SELECT auth.uid())
  OR owner_id = (SELECT auth.uid())
);
