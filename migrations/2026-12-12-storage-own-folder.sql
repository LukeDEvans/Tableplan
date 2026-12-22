-- 2026-12-12 — Storage: everyone can write their own folder in reading-content and
-- recipe-photos (ISSUES: "Only the owner's account can upload receipt photos" and "…a trip
-- picture"). Paths already start with the uploader's user id (scan-content.js,
-- media-content.js, recipes-ui.js, app.js uploadTripPicture). Additive only: the
-- existing email-keyed policies for the owner stay (permissive policies OR together), so
-- nothing he can do today changes. Reading another member's folder is NOT added:
-- reading-content also holds personal article bodies.

create policy "Own folder: upload reading content" on storage.objects for insert to authenticated
  with check (bucket_id = 'reading-content' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Own folder: read reading content" on storage.objects for select to authenticated
  using (bucket_id = 'reading-content' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Own folder: update reading content" on storage.objects for update to authenticated
  using (bucket_id = 'reading-content' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'reading-content' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Own folder: delete reading content" on storage.objects for delete to authenticated
  using (bucket_id = 'reading-content' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "Own folder: upload recipe photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'recipe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Own folder: update recipe photos" on storage.objects for update to authenticated
  using (bucket_id = 'recipe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'recipe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Own folder: delete recipe photos" on storage.objects for delete to authenticated
  using (bucket_id = 'recipe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
