-- Live sync listens to `notes` only (app/notes/use-notes.ts, one channel in the whole app). These three were published
-- for nothing: every write to them was still decoded and checked against each open subscription.
alter publication supabase_realtime drop table public.librarian_runs, public.note_meta, public.note_topics;
