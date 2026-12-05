-- Allow one employee to belong to multiple companies owned by the same user.
-- Depends on 20261205_multi_company_scope_foundation.sql and
-- 20261206_multi_company_membership_primitives.sql.
-- Guarded: refuse to remove the legacy uniqueness rule if any membership
-- cannot be assigned to a company. No membership rows are deleted or rewritten.

begin;

do $$
begin
  if exists (
    select 1
    from public.business_members
    where business_id is null
  ) then
    raise exception
      'Cannot enable per-company memberships: business_members contains rows without business_id. Backfill and verify these rows first.';
  end if;

  if exists (
    select 1
    from public.business_members
    group by business_id, user_id
    having count(*) > 1
  ) then
    raise exception
      'Cannot enable per-company memberships: duplicate (business_id, user_id) rows must be reviewed first.';
  end if;
end
$$;

-- The old constraint (owner_id, user_id) prevents the same employee from
-- joining two companies owned by the same account.
alter table public.business_members
  drop constraint if exists business_members_owner_id_user_id_key;

-- Every membership must belong to exactly one company after this migration.
alter table public.business_members
  alter column business_id set not null;

-- Replace the earlier partial index from 20261206 with a full unique index.
-- The guard above proves every membership has a business_id, so a partial
-- predicate is no longer needed. Drop it explicitly: CREATE INDEX IF NOT EXISTS
-- would otherwise silently keep the partial index with the same name.
drop index if exists public.business_members_business_user_uidx;

create unique index business_members_business_user_uidx
  on public.business_members (business_id, user_id);

commit;
