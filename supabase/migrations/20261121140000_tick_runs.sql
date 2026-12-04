-- The tick runs in parts (lib/tick/run.ts): one row per part per tick says how many people it had, how many it got
-- to, and how many were cut off by the time limit. A row with no finished_at was stopped mid-way. Server only.
-- It replaces the `entries` and `activity` job_runs rows that were written every tick for every person even when
-- nothing happened (Settings → System reads "the tick last ran" from here now).
create table public.tick_runs (
  id bigserial primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  part int not null default 1,
  parts int not null default 1,
  people int not null,
  done int not null default 0,
  cut_off int not null default 0
);
alter table public.tick_runs enable row level security;      -- no policies: only server code touches it
revoke all on public.tick_runs from anon, authenticated;
