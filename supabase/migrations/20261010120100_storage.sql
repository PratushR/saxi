-- Private bucket for debrief audio: audio/{user_id}/{entry_id}.{ext}
insert into storage.buckets (id, name, public, file_size_limit)
values ('audio', 'audio', false, 52428800)       -- 50 MB
on conflict (id) do nothing;

-- Each user may read, upload and overwrite (retries upsert) only inside their own folder.
create policy audio_owner_select on storage.objects for select to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy audio_owner_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy audio_owner_update on storage.objects for update to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);
