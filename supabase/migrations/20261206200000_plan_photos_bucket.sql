-- Chart-Fotos zum Tagesplan (Toby 06.12.2026: 1-3 Fotos pro Tag).
--
-- Privater Bucket: keine Storage-Policies fuer anon/authenticated, nur die
-- Service-Role (Route /api/daily-plan/photo) laedt hoch, erzeugt kurzlebige
-- signierte Links und loescht auf Tobys Knopfdruck.
--
-- Platz: Storage zaehlt nicht zur 500-MB-Datenbank, sondern zum eigenen
-- Kontingent (Free-Plan 1 GB). Die App verkleinert jedes Foto vor dem
-- Hochladen auf hoechstens 1600 px (JPEG, ca. 150-300 KB). 3 Fotos pro Tag
-- ergeben hoechstens ~0,9 MB/Tag, realistisch ~0,3 MB/Tag (~110 MB/Jahr).
-- Keine automatische Loeschung (nur mit Tobys OK); das Limit je Datei bremst
-- Ausreisser.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('plan-photos', 'plan-photos', false, 2097152, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
