-- Delete and sign up again gave a new trial, and new daily limits, every time (W5 decision D3; Pratush's "fix",
-- 2026-11-28). When an account is deleted, where its trial ended is kept under a scrambled code of its email address
-- (lib/account.ts emailCode: SHA-256 keyed with a server secret, so the code can't be turned back into the address
-- and can't be matched without the secret). The first "I agree" of a new account with the same address gets that end
-- back instead of 14 new days (lib/account.ts startTrial).
-- Kept 12 months, as the Privacy Policy says (version 2026-11-28.1): the tick's daily cleanup removes older rows.
-- Server only: row rules on with no policy, and nothing granted to the browser's roles.
create table public.past_trials (
  email_code text primary key check (email_code ~ '^[0-9a-f]{64}$'),
  trial_ends_at timestamptz not null,
  deleted_at timestamptz not null default now()
);
alter table public.past_trials enable row level security;
revoke all on public.past_trials from anon, authenticated;
