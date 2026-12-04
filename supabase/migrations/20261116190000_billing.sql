-- W1 step 1 · the billing foundation (docs/DEPLOY_PLAN.md §3.4a, 2026-11-16). Nothing here changes what anyone sees:
-- the app ignores all of it while BILLING_MODE is off.
--
-- 1. entitlements: who has access past their trial. One row per Dodo subscription (written from webhooks and the
--    daily check, always after re-reading the subscription from Dodo) or per grant of free time (tools/comp.ts).
-- 2. billing_events: every Dodo webhook, once (webhook_id is unique, so a second delivery changes nothing).
-- 3. email_sends: one row per user and email key, so each lifecycle email goes out once (pulled forward from W4).
-- 4. access_for(user): the one answer to "until when does this person have access, and why". The login token
--    carries it as the claim "access", so the app shows its one line without a query.

create table public.entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  source text not null check (source in ('dodo', 'comp')),     -- comp = free time given by hand
  subscription_id text unique,               -- Dodo's subscription id; null for free time
  plan text check (plan in ('monthly', 'yearly')),
  status text not null default 'active',     -- Dodo's status as it stands (active, on_hold, past_due, cancelled, …)
  ends_at timestamptz not null,              -- access until: the next billing date + 3 days' grace, or the end of free time
  renews_at timestamptz,                     -- Dodo's next_billing_date
  cancel_at_period_end boolean not null default false,
  currency text check (length(currency) = 3),
  amount integer,                            -- each period, in the currency's smallest unit, as Dodo charges it
  note text check (length(note) <= 300),     -- free time: why
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((source = 'dodo') = (subscription_id is not null))
);
create index entitlements_user on public.entitlements (user_id, ends_at desc);
alter table public.entitlements enable row level security;
create policy owner_read on public.entitlements for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.entitlements from authenticated, anon;

-- Server only. The payload holds the buyer's name and email as Dodo sent them: it goes when the account goes.
-- ponytail: rows are kept for good; prune past ~1 year in the tick's cleanup once there are many.
create table public.billing_events (
  id bigint generated always as identity primary key,
  webhook_id text not null unique,
  type text not null,
  user_id uuid references auth.users on delete cascade,        -- null when no account matched the customer
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);
create index billing_events_user on public.billing_events (user_id) where user_id is not null;
alter table public.billing_events enable row level security;
revoke all on public.billing_events from authenticated, anon;

-- Server only. key: 'trial-3d', 'trial-last', 'renewal:2027-11', …
create table public.email_sends (
  user_id uuid not null references auth.users on delete cascade,
  key text not null check (length(key) between 1 and 80),
  sent_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.email_sends enable row level security;
revoke all on public.email_sends from authenticated, anon;

-- The Dodo customer made for this account before its first checkout; webhooks are matched on it.
-- Test-mode ids are cleared at go-live (step 5): test and live customers are different.
alter table public.accounts add column dodo_customer_id text unique;

-- Until when a person has access, and why:
--   open  = no trial clock (the owner, accounts from before launch): no end date
--   trial = the trial's end is the latest date
--   comp  = free time ends latest · paid = a subscription ends latest · hold = that subscription's payment didn't go through
-- `until` is in epoch seconds (null for open) and may be in the past: access = open, or until > now.
-- Security definer: the login-token hook and the server call it; nobody signed in can (it takes any user id).
create function public.access_for(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_trial timestamptz;
  e record;
begin
  select trial_ends_at into v_trial from public.accounts where user_id = p_user;
  if v_trial is null then
    return jsonb_build_object('until', null, 'state', 'open');
  end if;
  select source, status, ends_at into e from public.entitlements
   where user_id = p_user order by ends_at desc limit 1;
  if e.ends_at is null or e.ends_at <= v_trial then
    return jsonb_build_object('until', extract(epoch from v_trial)::bigint, 'state', 'trial');
  end if;
  return jsonb_build_object('until', extract(epoch from e.ends_at)::bigint, 'state',
    case when e.source = 'comp' then 'comp' when e.status in ('on_hold', 'past_due') then 'hold' else 'paid' end);
end $$;
revoke execute on function public.access_for(uuid) from public, anon, authenticated;
grant execute on function public.access_for(uuid) to service_role, supabase_auth_admin;

-- The login token also carries "access" (left out for open accounts). Last, so a failure here keeps tz and consent.
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_user uuid := (event->>'user_id')::uuid;
  v_tz text;
  v_consent text;
  v_access jsonb;
begin
  select timezone into v_tz from public.settings where user_id = v_user;
  select version into v_consent from public.consents
   where user_id = v_user and kind = 'terms' and granted order by created_at desc limit 1;
  if v_tz is not null then event := jsonb_set(event, '{claims,tz}', to_jsonb(v_tz)); end if;
  if v_consent is not null then event := jsonb_set(event, '{claims,consent}', to_jsonb(v_consent)); end if;
  v_access := public.access_for(v_user);
  if v_access->>'state' <> 'open' then event := jsonb_set(event, '{claims,access}', v_access); end if;
  return event;
exception when others then
  return event;
end $$;
