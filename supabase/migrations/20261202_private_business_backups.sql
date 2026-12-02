-- Private per-owner backup storage for OM TRADERS. Apply in Supabase SQL Editor.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('om-traders-backups','om-traders-backups',false,52428800,array['application/json'])
on conflict (id) do update set public=false,file_size_limit=52428800,allowed_mime_types=array['application/json'];

drop policy if exists "OM backup owner read" on storage.objects;
create policy "OM backup owner read" on storage.objects for select to authenticated
using (bucket_id='om-traders-backups' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists "OM backup owner insert" on storage.objects;
create policy "OM backup owner insert" on storage.objects for insert to authenticated
with check (bucket_id='om-traders-backups' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists "OM backup owner update" on storage.objects;
create policy "OM backup owner update" on storage.objects for update to authenticated
using (bucket_id='om-traders-backups' and (storage.foldername(name))[1]=auth.uid()::text)
with check (bucket_id='om-traders-backups' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists "OM backup owner delete" on storage.objects;
create policy "OM backup owner delete" on storage.objects for delete to authenticated
using (bucket_id='om-traders-backups' and (storage.foldername(name))[1]=auth.uid()::text);
