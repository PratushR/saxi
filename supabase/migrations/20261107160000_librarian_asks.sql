-- The librarian's questions (his note of 7 Nov): merges, archives and renames of notes, topics and projects wait for a
-- yes in one queue. The night run and /note-lib add to it (tools/asks.ts), the Notes card shows it, his answers land
-- here, and the next run applies the yes ones. Before, the night run only listed them in its report on the web, and a
-- /note-lib by hand never saw that pile.
create table public.librarian_asks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  area text not null check (area in ('notes', 'projects')),
  key text not null,                         -- the same question twice is one row; a "no" is never asked again
  question text not null,
  why text,
  op jsonb not null,                         -- what a yes applies: a librarian plan op, or merge_project / archive_project
  answer text check (answer in ('yes', 'no')),
  answered_at timestamptz,
  applied_at timestamptz,
  outcome text,                              -- 'applied', or why it couldn't be (the note or project changed since)
  created_at timestamptz not null default now(),
  unique (user_id, key)
);
create index librarian_asks_open on public.librarian_asks (user_id) where answer is null;
alter table public.librarian_asks enable row level security;
create policy owner_read on public.librarian_asks for select to authenticated using (user_id = (select auth.uid()));
create policy owner_answer on public.librarian_asks for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- From the app only his answer changes; the tools write the rest with the service key.
revoke insert, update, delete on public.librarian_asks from authenticated, anon;
grant update (answer, answered_at) on public.librarian_asks to authenticated;

-- The day the card glows (0 = Sunday … 6 = Saturday), picked in Settings like the disconnect days.
alter table public.settings add column sort_day smallint not null default 0 check (sort_day between 0 and 6);
