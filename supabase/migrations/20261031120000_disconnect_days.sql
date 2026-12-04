-- Disconnect days (his ask, 31 Oct: "I take a digital detox on Sundays"): weekdays, 0 = Sunday … 6 = Saturday, on
-- which no debrief is expected. They don't count against the Timeline's sync and get no evening nudge.
alter table public.settings add column disconnect_days smallint[] not null default '{}'
  check (disconnect_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]);
