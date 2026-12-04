-- The watcher checks in every minute, even while nobody is at the PC; the Timer screen says when it last did and on
-- which computer, so "installed but idle" doesn't read as "not set up".
alter table public.settings
  add column tracking_seen_at timestamptz,
  add column tracking_device text;
