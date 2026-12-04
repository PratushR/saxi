-- Unify step 3 (docs/UNIFIED_PLAN.md): Sakshi's items become a full task list, a Google Tasks clone.
-- Lists are projects; "My Tasks" is items with no project.

alter table public.items
  add column starred boolean not null default false,
  add column due_time time,                                   -- optional time on the due date
  add column position double precision not null default 0,    -- "my order" among siblings; smaller = higher
  add column repeat jsonb;                                    -- {"every": n, "unit": "day"|"week"|"month"|"year"}; null = once

create index items_user_open_position on public.items (user_id, project_id, position) where status = 'open';

-- Tasks-screen changes go in the ledger like debrief changes, under their own source.
alter table public.events drop constraint events_source_check;
alter table public.events add constraint events_source_check
  check (source in ('debrief', 'google_tasks', 'trello', 'calendar', 'system', 'tasks'));

-- A timer can be started from a task.
alter table public.time_sessions add column item_id uuid references public.items on delete set null;

-- Fix: merging projects must move time sessions too; before this, the deleted project's sessions lost
-- their project (ON DELETE SET NULL).
create or replace function public.merge_projects(p_from uuid, p_into uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_from public.projects;
  v_into public.projects;
  v_events int;
  v_items int;
  v_sessions int;
begin
  select * into v_from from public.projects where id = p_from for update;
  select * into v_into from public.projects where id = p_into for update;
  if v_from.id is null or v_into.id is null or p_from = p_into or v_from.user_id <> v_into.user_id then
    raise exception 'pick two different projects of the same user' using errcode = 'PT400';
  end if;

  update public.events set project_id = p_into where project_id = p_from;
  get diagnostics v_events = row_count;
  update public.items set project_id = p_into where project_id = p_from;
  get diagnostics v_items = row_count;
  update public.time_sessions set project_id = p_into where project_id = p_from;
  get diagnostics v_sessions = row_count;

  update public.projects
     set aliases = coalesce((
           select array_agg(a order by a) from (
             select distinct on (lower(a)) a
               from unnest(v_into.aliases || v_from.aliases || array[v_from.name]) a
              where lower(a) <> lower(v_into.name)
              order by lower(a), a) x), '{}')
   where id = p_into;
  delete from public.projects where id = p_from;

  return jsonb_build_object('events', v_events, 'items', v_items, 'sessions', v_sessions, 'into', v_into.name);
end;
$$;

-- The next date of a repeating task, never in the past: a late tick doesn't leave a backlog of repeats.
create function public.next_repeat(p_from date, p_repeat jsonb, p_today date)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_step interval := (greatest(1, coalesce((p_repeat->>'every')::int, 1))::text || ' ' || coalesce(p_repeat->>'unit', 'day'))::interval;
  v_next date := (p_from + v_step)::date;
begin
  for i in 1..1000 loop
    exit when v_next >= p_today;
    v_next := (v_next + v_step)::date;
  end loop;
  return v_next;
end;
$$;

-- New task from the Tasks screen: top of its list (or of its parent's subtasks), event 'created'.
create function public.create_task(p jsonb)
returns public.items
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.items;
  v_day date := ((now() at time zone 'Asia/Kolkata') - interval '4 hours')::date;
  v_parent uuid := nullif(p->>'parent_id', '')::uuid;
  v_project uuid := nullif(p->>'project_id', '')::uuid;
  v_due date := nullif(p->>'due_date', '')::date;
  v_pos float8;
begin
  if v_parent is not null then                                -- a subtask lives in its parent's list
    select project_id into v_project from public.items where id = v_parent;
  end if;
  select coalesce(min(position), 0) - 1 into v_pos from public.items
   where status = 'open' and project_id is not distinct from v_project and parent_id is not distinct from v_parent;

  insert into public.items (title, project_id, parent_id, notes, due_date, first_due_date, due_time, starred,
                            repeat, position, source)
  values (p->>'title', v_project, v_parent, nullif(p->>'notes', ''), v_due, v_due, nullif(p->>'due_time', '')::time,
          coalesce((p->>'starred')::boolean, false),
          case when jsonb_typeof(p->'repeat') = 'object' then p->'repeat' end, v_pos, 'manual')
  returning * into v;

  insert into public.events (occurred_on, occurred_at, type, text, item_id, project_id, source)
  values (v_day, now(), 'created', v.title, v.id, v.project_id, 'tasks');
  return v;
end;
$$;

-- One change to a task from the Tasks screen, in one transaction, logged like a debrief would log it.
-- Rescheduling mirrors apply_extraction's reschedule_item (keep them in step): a later date is a push
-- (times_pushed + 1, first_due_date kept, event 'pushed' {from, to}); an earlier, first or cleared date
-- changes quietly. status: 'done' (also ticks open subtasks; a repeating task gets its next copy),
-- 'open' (untick; a same-day tick is taken back from the ledger), 'dropped' (Delete), 'restore' (Undo).
create function public.update_task(p_item uuid, p jsonb)
returns public.items
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.items;
  v_day date := ((now() at time zone 'Asia/Kolkata') - interval '4 hours')::date;
  v_due date;
  v_project uuid;
  v_taken int;
  v_event text;
  v_meta jsonb := '{}';
begin
  select * into v from public.items where id = p_item for update;
  if not found then
    raise exception 'task not found' using errcode = 'PT404';
  end if;

  if p ? 'title' and coalesce(p->>'title', '') <> '' then update public.items set title = p->>'title' where id = p_item; end if;
  if p ? 'notes' then update public.items set notes = nullif(p->>'notes', '') where id = p_item; end if;
  if p ? 'starred' then update public.items set starred = coalesce((p->>'starred')::boolean, false) where id = p_item; end if;
  if p ? 'due_time' then update public.items set due_time = nullif(p->>'due_time', '')::time where id = p_item; end if;
  if p ? 'position' then update public.items set position = (p->>'position')::float8 where id = p_item; end if;
  if p ? 'repeat' then
    update public.items set repeat = case when jsonb_typeof(p->'repeat') = 'object' then p->'repeat' end where id = p_item;
  end if;
  if p ? 'project_id' then                                    -- move to another list; subtasks go along
    v_project := nullif(p->>'project_id', '')::uuid;
    update public.items set project_id = v_project, parent_id = null where id = p_item;
    update public.items set project_id = v_project where parent_id = p_item;
  end if;

  if p ? 'due_date' then
    v_due := nullif(p->>'due_date', '')::date;
    if v_due is not null and v.due_date is not null and v_due > v.due_date then
      update public.items
         set due_date = v_due, times_pushed = times_pushed + 1, first_due_date = coalesce(first_due_date, v.due_date)
       where id = p_item;
      insert into public.events (occurred_on, occurred_at, type, text, item_id, project_id, source, meta)
      values (v_day, now(), 'pushed', v.title, v.id, coalesce(v_project, v.project_id), 'tasks',
              jsonb_build_object('from', v.due_date, 'to', v_due));
    else
      update public.items set due_date = v_due, first_due_date = coalesce(first_due_date, v_due) where id = p_item;
    end if;
  end if;

  case p->>'status'
    when 'done' then
      if v.status = 'open' then
        update public.items set status = 'done', completed_at = now()
         where id = p_item or (parent_id = p_item and status = 'open');
        v_event := 'done';
        if v.repeat is not null then
          select * into v from public.items where id = p_item;  -- pick up changes made above
          insert into public.items (title, project_id, parent_id, notes, due_date, first_due_date, due_time, starred,
                                    repeat, position, kind, committed_to, source)
          values (v.title, v.project_id, v.parent_id, v.notes,
                  public.next_repeat(coalesce(v.due_date, v_day), v.repeat, v_day),
                  public.next_repeat(coalesce(v.due_date, v_day), v.repeat, v_day),
                  v.due_time, v.starred, v.repeat, v.position, v.kind, v.committed_to, 'manual');
        end if;
      end if;
    when 'open' then
      if v.status = 'done' then
        update public.items set status = 'open', completed_at = null where id = p_item;
        delete from public.events where item_id = p_item and type = 'done' and occurred_on = v_day;
        get diagnostics v_taken = row_count;
        if v_taken = 0 then v_event := 'note'; v_meta := jsonb_build_object('reopened', true); end if;
      end if;
    when 'dropped' then
      if v.status <> 'dropped' then
        update public.items set status = 'dropped' where id = p_item or (parent_id = p_item and status = 'open');
        v_event := 'dropped';
      end if;
    when 'restore' then
      if v.status = 'dropped' then
        update public.items set status = 'open' where id = p_item;
        delete from public.events where item_id = p_item and type = 'dropped' and occurred_on = v_day;
      end if;
    else null;
  end case;

  update public.items set last_touched_at = now(), updated_at = now() where id = p_item;
  select * into v from public.items where id = p_item;
  if v_event is not null then
    insert into public.events (occurred_on, occurred_at, type, text, item_id, project_id, source, meta)
    values (v_day, now(), v_event, case when v_event = 'note' then 'Reopened: ' || v.title else v.title end,
            v.id, v.project_id, 'tasks', v_meta);
  end if;
  return v;
end;
$$;

revoke execute on function public.create_task(jsonb), public.update_task(uuid, jsonb), public.next_repeat(date, jsonb, date)
  from public, anon;
grant execute on function public.create_task(jsonb), public.update_task(uuid, jsonb), public.next_repeat(date, jsonb, date)
  to authenticated, service_role;
