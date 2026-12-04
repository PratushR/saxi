-- W1 step 4 (docs/DEPLOY_PLAN.md §3.4a, 2026-11-16): when a subscription was first and last paid for (payments above
-- zero; a trial's start is a 0 payment). The 14 days to withdraw run from these, so Settings → Plan knows whether to
-- offer "Withdraw from contract here" without asking Dodo on every load.
alter table public.entitlements add column first_paid_at timestamptz, add column last_paid_at timestamptz;

-- The billing country Dodo holds for the subscription: the right to withdraw is law in the EU and the UK, a courtesy
-- (once per person) elsewhere, and the UK also has it after a yearly renewal.
alter table public.entitlements add column country text check (length(country) = 2);
