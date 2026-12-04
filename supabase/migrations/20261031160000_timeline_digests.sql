-- Timeline digests (his board feedback of 31 Oct: "a timeline is of no use if I can't make meaning out of it"):
-- for each day, week, month and year a title, a one-line summary for the card one level up, a short story for its own
-- page, and (months, years) 3–5 key memories. Claude writes them in the night run (workflows/note-lib.md, Night run
-- D) through tools/timeline-apply.ts; the Timeline shows them and falls back to what it can work out until then.
create table public.timeline_digests (
  user_id uuid not null references auth.users (id) on delete cascade,
  scope text not null check (scope in ('day', 'week', 'month', 'year')),
  period date not null,                                    -- the day; the week's Monday; the month's 1st; 1 Jan
  title text not null check (char_length(title) between 1 and 60),
  line text not null check (char_length(line) between 1 and 160),
  story text not null default '' check (char_length(story) <= 1200),
  memories jsonb not null default '[]'::jsonb,             -- [{ day, text }], months and years only
  workflow text not null,                                  -- e.g. timeline.v1
  written_at timestamptz not null default now(),
  primary key (user_id, scope, period)
);
alter table public.timeline_digests enable row level security;
create policy owner_read on public.timeline_digests for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.timeline_digests from anon, authenticated;
grant select on public.timeline_digests to authenticated;                    -- writes: the service role (the tool)
