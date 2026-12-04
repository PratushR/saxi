-- Automatic time tracking, the way Rize does it (2026-10-13). A watcher on the PC (desktop/saxi-watcher.py) notes
-- the program in front and its window title, and sends them through /api/activity with the PC token. Saxi files
-- that activity into time sessions marked auto (lib/autotrack/). Only metadata: no screenshots, no keystrokes.

create table public.activity (
  id uuid primary key,                                  -- made by the watcher, so a re-sent window updates in place
  user_id uuid not null references auth.users on delete cascade,
  device text not null,                                 -- the computer's name
  app text not null,                                    -- the program, e.g. Code.exe
  title text not null default '',                       -- its window title; '' for private windows
  started_at timestamptz not null,
  ended_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (ended_at >= started_at)
);
create index activity_user_ended on public.activity (user_id, ended_at);

-- He can read his own; only /api/activity writes (service role, after checking the PC token).
alter table public.activity enable row level security;
create policy owner_read on public.activity for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.activity from anon;
grant select on public.activity to authenticated;

-- A session Saxi filed from the PC's activity. His edits make it his like any other; the flag only says where it came from.
alter table public.time_sessions add column auto boolean not null default false;

alter table public.settings
  add column tracking_paused_from timestamptz,          -- a pause (or turning it off) began here
  add column tracking_paused_until timestamptz,         -- null = on; 'infinity' = off; else paused until then
  add column activity_filed_until timestamptz,          -- activity that ended before this is filed into sessions
  add column activity_claimed_at timestamptz;           -- a filing run is in progress (one at a time)
