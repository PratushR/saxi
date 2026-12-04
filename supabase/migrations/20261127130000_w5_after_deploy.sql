-- W5, part 2 of 2: what can only change once the new app code is live (workflows/deploy.md §6: a migration that takes
-- something away runs AFTER the code that stopped using it).

-- ---- activity: a window is one person's ---------------------------------------------------------------------------
-- The id is made on the person's computer and was the whole primary key, so an upload carrying an id that another
-- person's row had would overwrite that row, owner included (finding 8 of the 2026-11-14 review). The new code saves
-- by (user_id, id); the old key on id alone goes.
alter table public.activity drop constraint activity_pkey;
alter table public.activity add constraint activity_pkey primary key using index activity_user_id_id;

-- ---- settings: a person changes their choices, not the server's bookkeeping ---------------------------------------
-- One rule covered every column, so a signed-in browser could also write pc_token_hash (a PC token for the account
-- that never expires, shows in no list, and since W5 is the only kind that can read the voice profile), the filing
-- marks and the brief. Now: the columns Settings, the tracking sheet and the voice profile change. No inserts: the
-- row is made at sign-up.
revoke insert, update on public.settings from authenticated;
grant update (
  timezone, day_starts_at, morning_brief_at, debrief_nudge_at, weekly_review_dow, weekly_review_at, stale_after_days,
  auto_apply_high_confidence, audio_retention_days, vocabulary, corrections, tracking_paused_from, tracking_paused_until,
  tracking_screen, disconnect_days, breaks_on, break_after_min, break_min, sort_day, about
) on public.settings to authenticated;

-- ---- Permissions that only the row rules were holding back ---------------------------------------------------------
-- Read from the live project on 2026-11-27: nothing here was reachable (row rules are on everywhere and none lets
-- these through), but a table should not rely on one layer.
-- Server-written tables that people only read: no write permission either.
revoke insert, update, delete on public.activity, public.job_runs, public.calendar_events, public.nudges_log, public.reviews from authenticated;
-- Server-only tables that still had every default permission.
revoke all on public.access_requests, public.contact_messages, public.uptime_watch, public.waitlist from anon, authenticated;
-- Tables a signed-in person reads their own rows of: nothing for signed-out visitors.
revoke select on public.accounts, public.consents, public.credits, public.entitlements, public.librarian_asks,
  public.night_runs, public.note_merges, public.profiles, public.user_roles from anon;
