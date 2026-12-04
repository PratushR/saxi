-- W4 step 2 (docs/DEPLOY_PLAN.md §3.7): when a person first opened a review. "Your week" by email goes out only for
-- a weekly review nobody opened (lib/lifecycle.ts). Written by the server when the review screen is shown.
alter table public.reviews add column opened_at timestamptz;
