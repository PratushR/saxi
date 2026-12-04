-- W1 step 2 (docs/DEPLOY_PLAN.md §3.4a, 2026-11-16): two things the webhook code needs.

-- A refunded or disputed period: the next billing date it ran to. While Dodo still reports that same date, access stays
-- ended whatever the subscription's status says (the daily check would otherwise hand it back); a later paid period clears it.
alter table public.entitlements add column void_renews_at timestamptz;

-- Test mode only: the delivery exactly as it arrived (body and the three webhook-* headers), so tests can replay real
-- deliveries with their real signatures. Live deliveries leave both null.
alter table public.billing_events add column raw text, add column headers jsonb;
