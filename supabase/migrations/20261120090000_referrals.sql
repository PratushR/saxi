-- W3 · referrals in days (docs/DEPLOY_PLAN.md §3.6, 2026-11-20). Who referred whom is accounts.referred_by (L2);
-- this adds the reward ledger and the days people use Saxi. Cash (a year banked) comes later.

-- The reward ledger. One row per friend and reason, so a reward can't land twice. Read your own; only the server writes.
--   invited = the friend's own 7 days (a 21-day trial) · joined = 7 for the referrer once the friend made a first capture
--   active  = 7 more when the friend used Saxi 5 of their first 7 days · paid = 30 when the friend's first payment stayed
-- `days` is what landed: fewer (or 0) once a year of free time is banked. `landed`: trial (the trial's end moved),
-- comp (free time), dodo (the next charge moved), capped (nothing landed).
create table public.credits (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  friend_id uuid references auth.users on delete set null,
  reason text not null check (reason in ('invited', 'joined', 'active', 'paid')),
  days integer not null check (days between 0 and 366),
  landed text check (landed in ('trial', 'comp', 'dodo', 'capped')),
  created_at timestamptz not null default now(),
  unique (friend_id, reason)
);
create index credits_user on public.credits (user_id);
alter table public.credits enable row level security;
create policy owner_read on public.credits for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.credits from authenticated, anon;

-- The days a person opened Saxi (their own day: zone, 04:00). Written once a day per device by /api/seen. Server only.
create table public.active_days (
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  primary key (user_id, day)
);
alter table public.active_days enable row level security;
revoke all on public.active_days from authenticated, anon;

-- Days added to a trial that is still running, in one step (two rewards at once can't lose one). Its "3 days left"
-- email goes again before the new end. Null: no trial running. Server only.
create function public.add_trial_days(p_user uuid, p_days integer)
returns timestamptz language sql volatile security definer set search_path = '' as $$
  update public.accounts set trial_ends_at = trial_ends_at + make_interval(days => p_days), trial_notice_at = null
   where user_id = p_user and trial_ends_at > now()
  returning trial_ends_at;
$$;
revoke execute on function public.add_trial_days(uuid, integer) from public, anon, authenticated;
grant execute on function public.add_trial_days(uuid, integer) to service_role;

-- Settings → Invite counts the friends who joined with a person's code.
create index accounts_referred_by on public.accounts (referred_by) where referred_by is not null;

-- Waitlist codes carry over: someone on the October waitlist keeps the code their old links (saxi.me/?ref=…) carry.
update public.accounts a set referral_code = w.ref_code
  from public.waitlist w join auth.users u on lower(u.email) = w.email
 where a.user_id = u.id and a.referral_code <> w.ref_code
   and not exists (select 1 from public.accounts x where x.referral_code = w.ref_code);
