-- W3 follow-up (2026-11-21, his call): the reward for a friend opening Saxi on 5 of their first 7 days is gone, so
-- nothing records the days a person opened Saxi any more. Whoever invites a friend earns `joined` (7 days) and `paid`
-- (30). No `active` credit ever landed; active_days held 2 rows of one person.
drop table public.active_days;
alter table public.credits drop constraint credits_reason_check,
  add constraint credits_reason_check check (reason in ('invited', 'joined', 'paid'));
