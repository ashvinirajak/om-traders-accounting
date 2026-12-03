-- LekhaNova: employee invitation lifecycle and deactivation.
-- Additive migration. Existing memberships remain active by default.
ALTER TABLE public.business_members
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS business_members_owner_active_idx
  ON public.business_members(owner_id, is_active);

CREATE OR REPLACE FUNCTION public.has_business_permission(
  business_owner uuid,
  permission_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    (SELECT auth.uid()) = business_owner
    OR EXISTS (
      SELECT 1 FROM public.business_members bm
      WHERE bm.owner_id = business_owner
        AND bm.user_id = (SELECT auth.uid())
        AND bm.is_active IS TRUE
        AND (bm.role = 'admin' OR permission_key IS NULL OR bm.permissions -> permission_key = 'true'::jsonb)
    );
$function$;

-- Revoke both the inherited PUBLIC grant and any legacy direct anon grant.
REVOKE ALL ON FUNCTION public.has_business_permission(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_business_permission(uuid, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
