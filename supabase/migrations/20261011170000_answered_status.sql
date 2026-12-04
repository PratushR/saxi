-- Assistant step 2 (docs/ASSISTANT_PLAN.md): a recording that only asked Sakshi questions ends 'answered'.
-- Nothing to review, so it stays off the "Waiting for you" list and the timeline (both list other statuses),
-- and claim_entry and apply_extraction refuse it like an applied entry.
alter table public.entries drop constraint entries_status_check;
alter table public.entries add constraint entries_status_check check (status in
  ('uploaded', 'transcribing', 'extracting', 'needs_review', 'applied', 'failed', 'archived', 'answered'));
