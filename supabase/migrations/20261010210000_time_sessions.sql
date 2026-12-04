-- Unify step 2 (docs/UNIFIED_PLAN.md): the time tracker's sessions, now in Sakshi's database.
-- The running timer lives here, not in the browser, so it can start on the phone and stop on the laptop.

create table public.time_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,                              -- null while running
  description text,                                  -- his own words, never rewritten
  title text,                                        -- Gemini
  summary text,                                      -- Gemini
  project_id uuid references public.projects on delete set null,
  project_suggestion text,                           -- a new project Gemini proposed; he adds it or picks another
  focus_level smallint check (focus_level between 1 and 10),
  effective_seconds int check (effective_seconds >= 0),   -- how long it could have taken; null = not estimated
  input_mode text not null default 'text' check (input_mode in ('text', 'voice')),
  ai_status text not null default 'skipped' check (ai_status in ('pending', 'ok', 'failed', 'skipped')),
  models jsonb,                                      -- provider, model id, prompt version, latency of the summary
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at > started_at)
);

-- One running timer per user: a double tap or a second device can't start another.
create unique index time_sessions_one_running on public.time_sessions (user_id) where ended_at is null;
create index time_sessions_user_started on public.time_sessions (user_id, started_at desc);

alter table public.time_sessions enable row level security;
create policy owner_all on public.time_sessions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.time_sessions from anon;
grant select, insert, update, delete on public.time_sessions to authenticated;
