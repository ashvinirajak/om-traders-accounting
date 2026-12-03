-- OM TRADERS: private Cloud Backup storage bucket and owner-scoped access.
-- Safe to re-run. Existing business records and existing storage objects are untouched.
-- Run in Supabase SQL Editor after reviewing the migration.

BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'om-traders-backups',
  'om-traders-backups',
  false,
  52428800,
  ARRAY['application/json']::text[]
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 52428800,
    allowed_mime_types = ARRAY['application/json']::text[];

-- Each owner can access only objects stored under their own auth user UUID folder.
DROP POLICY IF EXISTS "OM backups owner read" ON storage.objects;
CREATE POLICY "OM backups owner read"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'om-traders-backups'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

DROP POLICY IF EXISTS "OM backups owner insert" ON storage.objects;
CREATE POLICY "OM backups owner insert"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'om-traders-backups'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

DROP POLICY IF EXISTS "OM backups owner update" ON storage.objects;
CREATE POLICY "OM backups owner update"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'om-traders-backups'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
)
WITH CHECK (
  bucket_id = 'om-traders-backups'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

DROP POLICY IF EXISTS "OM backups owner delete" ON storage.objects;
CREATE POLICY "OM backups owner delete"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'om-traders-backups'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

COMMIT;
