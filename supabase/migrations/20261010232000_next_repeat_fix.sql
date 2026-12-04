-- Fix next_repeat: its 1000-step cap stopped a long-overdue daily task in the past (2000-01-01 → 2002-09-28).
-- Days and weeks now jump straight to the first date on or after today; months and years count steps from
-- the original date, so a task on the 31st comes back on the 31st (or the month's last day), not drifting to the 28th.
create or replace function public.next_repeat(p_from date, p_repeat jsonb, p_today date)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_every int := greatest(1, coalesce((p_repeat->>'every')::int, 1));
  v_unit text := coalesce(p_repeat->>'unit', 'day');
  v_days int;
  v_n int := 1;
  v_next date;
begin
  if v_unit in ('day', 'week') then
    v_days := v_every * case v_unit when 'week' then 7 else 1 end;
    return p_from + v_days * greatest(1, ceil((p_today - p_from)::numeric / v_days)::int);
  end if;
  loop
    v_next := (p_from + ((v_n * v_every)::text || ' ' || v_unit)::interval)::date;
    exit when v_next >= p_today;
    v_n := v_n + 1;
  end loop;
  return v_next;
end;
$$;
