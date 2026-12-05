-- Allow one owner to manage multiple companies and create them securely.
-- Depends on 20261205_multi_company_scope_foundation.sql and 20261206_multi_company_membership_primitives.sql.
-- Draft only: not applied to the live database.

begin;
alter table public.businesses drop constraint if exists businesses_owner_id_key;
create index if not exists businesses_owner_id_idx on public.businesses(owner_id);

create or replace function public.create_om_business(
  p_business_name text,
  p_address text default null,
  p_phone text default null,
  p_gstin text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_business_id uuid;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if nullif(btrim(p_business_name), '') is null then raise exception 'Company name is required'; end if;
  if length(btrim(p_business_name)) > 120 then raise exception 'Company name must be 120 characters or fewer'; end if;
  if p_gstin is not null and btrim(p_gstin) <> ''
     and upper(btrim(p_gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'GSTIN format is invalid';
  end if;
  insert into public.businesses(owner_id,business_name,address,phone,gstin)
  values (v_user,btrim(p_business_name),nullif(btrim(p_address),''),nullif(btrim(p_phone),''),nullif(upper(btrim(p_gstin)),''))
  returning id into v_business_id;
  return v_business_id;
end;
$$;
revoke all on function public.create_om_business(text,text,text,text) from public, anon;
grant execute on function public.create_om_business(text,text,text,text) to authenticated;
commit;
