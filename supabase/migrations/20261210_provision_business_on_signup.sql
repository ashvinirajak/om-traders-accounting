-- Provision an isolated business and owner membership for every new Auth user.
-- User metadata is used only for display fields, never for authorization.
create or replace function public.provision_business_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business_name text;
  v_phone text;
begin
  v_business_name := nullif(trim(coalesce(new.raw_user_meta_data ->> 'business_name', '')), '');
  v_phone := nullif(trim(coalesce(new.raw_user_meta_data ->> 'phone', '')), '');

  insert into public.businesses (owner_id, business_name, phone)
  values (new.id, coalesce(v_business_name, 'My Business'), v_phone)
  on conflict (owner_id) do nothing;

  insert into public.business_members
    (owner_id, user_id, role, permissions, email, is_active)
  values
    (new.id, new.id, 'admin',
     '{"sales":true,"purchase":true,"stock":true,"parties":true,"vouchers":true,"reports":true}'::jsonb,
     new.email, true)
  on conflict do nothing;

  return new;
end;
$$;

revoke all on function public.provision_business_for_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_provision_business on auth.users;
create trigger on_auth_user_created_provision_business
after insert on auth.users
for each row execute function public.provision_business_for_new_user();
