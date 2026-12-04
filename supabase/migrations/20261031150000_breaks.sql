-- Upgrades cycle 5, B7 (his note of 29 Oct): mindful breaks. A soft bell after `break_after_min` of one timer
-- session; take a break (box breathing for `break_min`), snooze, or not this session. On by default, one switch off.
alter table public.settings
  add column breaks_on boolean not null default true,
  add column break_after_min smallint not null default 50 check (break_after_min between 15 and 180),
  add column break_min smallint not null default 10 check (break_min between 2 and 30);
