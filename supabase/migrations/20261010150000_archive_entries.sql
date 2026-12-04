-- Archive: take an entry off the "Waiting for you" list without putting anything on the timeline.
-- The row (transcript, extraction, audio) is kept; claim_entry and apply_extraction already refuse it
-- because 'archived' is not one of the statuses they accept.
alter table public.entries drop constraint entries_status_check;
alter table public.entries add constraint entries_status_check check (status in
  ('uploaded', 'transcribing', 'extracting', 'needs_review', 'applied', 'failed', 'archived'));
alter table public.entries add column archived_at timestamptz;
