-- "Report" beside what Saxi's AI wrote (docs/LAUNCH_PLAN.md §2a #13; Google Play's rule for apps with AI answers: a
-- person can flag one without leaving the app). A report keeps the words as they were shown, so it still reads after
-- the recording changes or goes. Written by the server only (app/api/report), after it has checked who is asking;
-- nobody reads it through the API. It goes when the account goes.
create table public.ai_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  place text not null check (place in ('answer', 'question')),   -- Saxi's spoken answer · what Saxi asked
  entry_id uuid references public.entries on delete set null,    -- the recording, when the words came from one
  shown text not null check (length(shown) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index ai_reports_user on public.ai_reports (user_id, created_at desc);
alter table public.ai_reports enable row level security;
revoke all on public.ai_reports from authenticated, anon;
