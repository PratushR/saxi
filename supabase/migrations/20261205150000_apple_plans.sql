-- A3 steps 7 and 8 (docs/APPLE_PLAN.md, 2026-12-05): a plan bought in the iPhone app is a row in `entitlements` like a
-- Dodo one, with source 'apple'. Its subscription_id is Apple's original transaction id (digits; Dodo's start "sub_",
-- so the two never meet), and its status is written in the words the rest of the app already knows (active, on_hold,
-- past_due, expired), so access_for and the app's one line need no change (lib/billing/apple.ts does the mapping).
-- A plan bought in Apple's test store (TestFlight, App Review) carries note = 'sandbox'.
-- Only adds a value: nothing the running code writes is refused by the new rules.

alter table public.entitlements drop constraint entitlements_source_check;
alter table public.entitlements add constraint entitlements_source_check check (source in ('dodo', 'apple', 'comp'));

-- Was: (source = 'dodo') = (subscription_id is not null). Free time is the one kind without a subscription.
alter table public.entitlements drop constraint entitlements_check;
alter table public.entitlements add constraint entitlements_check check ((source = 'comp') = (subscription_id is null));

-- A friend's reward for someone whose plan is Apple's moves that plan's next charge (lib/referrals.ts): its own word.
alter table public.credits drop constraint credits_landed_check;
alter table public.credits add constraint credits_landed_check check (landed in ('trial', 'comp', 'dodo', 'apple', 'capped'));
