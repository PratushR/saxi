-- W4 step 3 (docs/DEPLOY_PLAN.md §3.9): how Saxi is going for people (Bad · Fine · Good, with a few words if they
-- like), and the words they agree to show on saxi.me. Both are written by the server only (lib/feedback.ts), after
-- it has checked who is asking; nobody reads them through the API. Both go when the account goes.

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  rating text check (rating in ('bad', 'fine', 'good')),      -- null: they closed the question without answering
  words text check (length(words) <= 2000),
  asked_review boolean not null default false,                 -- this answer was followed by "share a line on saxi.me?"
  created_at timestamptz not null default now()
);
create index feedback_user on public.feedback (user_id, created_at desc);
alter table public.feedback enable row level security;
revoke all on public.feedback from authenticated, anon;

-- One per person. Their words stay as written; a change goes back to pending.
create table public.testimonials (
  user_id uuid primary key references auth.users on delete cascade,
  words text not null check (length(words) between 1 and 600),
  name text not null check (length(name) between 1 and 60),    -- as they chose to be shown
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  consented_at timestamptz not null default now(),             -- they ticked "show my words and this name on saxi.me"
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.testimonials enable row level security;
revoke all on public.testimonials from authenticated, anon;
