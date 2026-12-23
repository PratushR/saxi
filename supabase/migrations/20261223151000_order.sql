-- Accountability, step 3 (docs/ACCOUNTABILITY_PLAN.md): the order, one weekly goal that comes first and comes back by
-- itself when it is ticked. It is a row in items (a goal that repeats every week in a project), so no new table.

-- The switch. Off for everyone: without it nobody sees anything of steps 3 to 7. The code reads it, so this file runs
-- BEFORE that code. Since 20261127130000 a person may change only the listed columns of their settings: this one too.
alter table public.settings add column order_on boolean not null default false;
grant update (order_on) on public.settings to authenticated;

-- An order finished late is finished for the week it was done in, so its copy waits for the week after: dated this week's,
-- it would ask for the same week twice. Done on a Monday, it is still about the week before. Everything else, and everyone
-- without the switch, keeps the plain day of 20261223150000.
create or replace function public.next_due(p_item public.items, p_today date, p_done date)
returns date language sql stable set search_path = '' as $$
  select public.next_repeat(coalesce(p_item.due_date, p_today), p_item.repeat, greatest(p_today,
    (select p_done + 7 - extract(isodow from p_done - 1)::int      -- the first Monday from the day it was done
       from public.settings s
      where s.user_id = p_item.user_id and s.order_on
        and p_item.kind = 'goal' and p_item.project_id is not null and p_item.repeat->>'unit' = 'week')));
$$;
