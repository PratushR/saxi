-- Sakshi Phase 1 core tables (docs/BUILD_PLAN.md "Data model").
-- Every row belongs to one user. user_id defaults to auth.uid() so the phone never sends it;
-- service-role code must set it explicitly (auth.uid() is null there, so a miss fails loudly).

create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  timezone text not null default 'Asia/Kolkata',
  day_starts_at time not null default '04:00',
  debrief_nudge_at time default '21:30',
  morning_brief_at time default '08:30',
  weekly_review_dow smallint default 0,          -- 0 = Sunday
  weekly_review_at time default '18:00',
  stale_after_days int default 7,
  auto_apply_high_confidence boolean default false,
  audio_retention_days int default 30,
  google_default_tasklist_id text,
  trello_member_id text,
  trello_board_ids text[] default '{}',
  trello_done_list_ids text[] default '{}',
  vocabulary text[] default '{}'                 -- extra spellings for transcription
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  aliases text[] not null default '{}',
  kind text not null default 'internal' check (kind in ('client', 'internal', 'personal')),
  status text not null default 'active' check (status in ('active', 'paused', 'done', 'dropped')),
  google_tasklist_id text,
  trello_board_id text,
  target_date date,
  created_at timestamptz not null default now()
);

create table public.entries (                    -- every capture
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  kind text not null default 'debrief' check (kind in ('debrief', 'quick', 'catch_up', 'plan')),
  source text not null check (source in ('voice', 'text')),
  audio_path text, audio_mime text, audio_seconds int,
  transcript text,
  status text not null default 'uploaded' check (status in
    ('uploaded', 'transcribing', 'extracting', 'needs_review', 'applied', 'failed')),
  attempts int not null default 0, error text,
  entry_day date,                                -- local day the entry is about
  summary text,
  energy smallint,                               -- 1-5, only when he says how he feels
  extraction jsonb,                              -- raw model output (+ dropped ops, applied ops)
  prompt_versions jsonb, models jsonb,           -- ids, provider, latency, token counts
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), -- lets a stuck entry be reclaimed after 5 minutes
  applied_at timestamptz
);

create table public.items (                      -- tasks, promises, goals
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  project_id uuid references public.projects on delete set null,
  parent_id uuid references public.items on delete set null,
  title text not null,
  kind text not null default 'task' check (kind in ('task', 'commitment', 'goal')),
  committed_to text,                             -- who a promise is to
  status text not null default 'open' check (status in ('open', 'done', 'dropped')),
  blocked boolean not null default false,
  due_date date,                                 -- Google Tasks 'due' = the scheduled day
  first_due_date date,
  times_pushed int not null default 0,
  started_at timestamptz not null default now(), -- first seen; Google has no created date
  completed_at timestamptz,
  last_touched_at timestamptz not null default now(),
  source text check (source in ('debrief', 'google_tasks', 'manual')),
  google_task_id text unique, google_tasklist_id text,
  google_etag text, google_updated timestamptz,
  created_from_entry uuid references public.entries on delete set null,
  notes text,
  updated_at timestamptz not null default now()
);

create table public.events (                     -- append-only ledger
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  occurred_on date not null,                     -- local date
  occurred_at timestamptz,
  type text not null check (type in ('done', 'progress', 'created', 'pushed', 'blocked',
    'unblocked', 'dropped', 'decision', 'win', 'idea', 'note', 'meeting')),
  text text not null,
  item_id uuid references public.items on delete set null,
  project_id uuid references public.projects on delete set null,
  entry_id uuid references public.entries on delete set null,
  source text not null check (source in ('debrief', 'google_tasks', 'trello', 'calendar', 'system')),
  external_ref text,                             -- idempotency key, e.g. a Trello action id
  meta jsonb not null default '{}',              -- {from,to} for pushes; {why,reopen_if} for decisions
  created_at timestamptz not null default now(),
  unique (user_id, source, external_ref)
);

create table public.focus (                      -- today's 3
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  day date not null,
  rank smallint not null check (rank between 1 and 3),
  item_id uuid not null references public.items on delete cascade,
  primary key (user_id, day, rank)
);

create index events_user_day on public.events (user_id, occurred_on);
create index items_user_status_due on public.items (user_id, status, due_date);

-- RLS: each user sees and writes only their own rows. anon gets nothing.
alter table public.settings enable row level security;
create policy owner_all on public.settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.projects enable row level security;
create policy owner_all on public.projects for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.entries enable row level security;
create policy owner_all on public.entries for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.items enable row level security;
create policy owner_all on public.items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.events enable row level security;
create policy owner_all on public.events for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.focus enable row level security;
create policy owner_all on public.focus for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.settings, public.projects, public.entries, public.items, public.events, public.focus from anon;
grant select, insert, update, delete
  on public.settings, public.projects, public.entries, public.items, public.events, public.focus
  to authenticated;
