-- Private, owner-scoped Cloud Backup storage for LekhaNova.
-- Safe to apply more than once; never exposes backup files publicly.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('om-traders-backups', 'om-traders-backups', false, 52428800, array['application/json'])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Remove older singular/plural variants so each operation has one policy.
drop policy if exists "OM backup owner read" on storage.objects;
drop policy if exists "OM backups owner read" on storage.objects;
create policy "OM backups owner read"
on storage.objects for select to authenticated
using (
  bucket_id = 'om-traders-backups'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "OM backup owner insert" on storage.objects;
drop policy if exists "OM backups owner insert" on storage.objects;
create policy "OM backups owner insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'om-traders-backups'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "OM backup owner update" on storage.objects;
drop policy if exists "OM backups owner update" on storage.objects;
create policy "OM backups owner update"
on storage.objects for update to authenticated
using (
  bucket_id = 'om-traders-backups'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'om-traders-backups'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "OM backup owner delete" on storage.objects;
drop policy if exists "OM backups owner delete" on storage.objects;
create policy "OM backups owner delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'om-traders-backups'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
