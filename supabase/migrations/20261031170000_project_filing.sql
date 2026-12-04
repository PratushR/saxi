-- Projects that file right (his note of 31 Oct: "the projects which map my tasks had been 20% accurate, too broad").
-- 1. projects.description: what belongs in a project and what doesn't. Every filer (debrief, typed tasks, timer
--    sessions, the PC) reads it, so close projects ("Saxi" vs "Saxi launch") are told apart by meaning, not by a word.
-- 2. project_by_him on tasks and sessions: he put it there himself (moved it, made it inside a list, picked it on the
--    session sheet). The nightly filing tidy never moves those.
-- 3. filing_runs: each filing tidy keeps the rows as they were, so a run can be put back in one go.

alter table public.projects add column description text;
alter table public.items add column project_by_him boolean not null default false;
alter table public.time_sessions add column project_by_him boolean not null default false;

update public.time_sessions set project_by_him = true where models ? 'fixed_by_him';

create table public.filing_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  ran_at timestamptz not null default now(),
  plan jsonb not null,
  undo jsonb not null,                               -- {projects, items, sessions}: id -> fields before the run (null = created)
  undone_at timestamptz
);
create index filing_runs_user on public.filing_runs (user_id, ran_at desc);

alter table public.filing_runs enable row level security;
create policy owner_all on public.filing_runs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.filing_runs from anon;
grant select, insert, update, delete on public.filing_runs to authenticated;
