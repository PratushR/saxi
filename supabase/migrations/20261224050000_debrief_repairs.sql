-- Accountability, found when whole weeks were lived through every layer at once (docs/ACCOUNTABILITY_PLAN.md). Both functions
-- are 20261223150000's; only this is new, for everyone:
--   apply_extraction
--   * a day's old pick that has to make room gets the day as its date, as a new pick without a place does; it used to vanish.
--   * a new task with the words of one made since the debrief was said is that one: two debriefs in an evening, applied
--     together, made it twice.
--   * a pick's text goes on top of the details: said again, the latest points are the ones that count.
--   update_task
--   * Undo after Delete brings back the steps that went with their task.
-- Same arguments, answers and errors, so it can run before or after the code that ships with it.
CREATE OR REPLACE FUNCTION public.apply_extraction(p_entry_id uuid, p_ops jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_entry public.entries;
  v_user uuid;
  v_today date;          -- the person's own day
  v_op jsonb;
  v_kind text;
  v_day date;
  v_item public.items;
  v_item_id uuid;
  v_project_id uuid;
  v_due date;
  v_note public.notes;
  v_event text;          -- event type to log for this op, if any
  v_text text;
  v_meta jsonb;
  v_new_projects jsonb := '{}';  -- lower(name)  -> id, for later ops in this batch
  v_new_items jsonb := '{}';     -- lower(title) -> id, for plan_today on new tasks
  v_replaced jsonb := '{}';      -- later days this batch picks for -> the picks they had
  v_next jsonb := '{}';          -- a repeating task finished in this batch -> its next copy
  v_copy uuid;
  v_named text[];                -- the tasks this debrief has cards on: a step among them is left to its own card
  v_rename text;                 -- the card's new words for the same work
  v_rank int;
  v_count int := 0;
begin
  select * into v_entry from public.entries where id = p_entry_id for update;
  if not found then
    raise exception 'entry % not found', p_entry_id using errcode = 'PT404';
  end if;
  if v_entry.status = 'applied' then
    raise exception 'entry already applied' using errcode = 'PT409';
  end if;
  if v_entry.status <> 'needs_review' then
    raise exception 'entry is %, not ready to apply', v_entry.status using errcode = 'PT409';
  end if;
  v_user := v_entry.user_id;
  v_today := public.user_today(v_user);
  v_named := array(select o->>'item_id' from jsonb_array_elements(coalesce(p_ops, '[]'::jsonb)) o where o->>'item_id' <> '');

  for v_op in select value from jsonb_array_elements(coalesce(p_ops, '[]'::jsonb)) loop
    v_kind := v_op->>'op';
    v_item := null; v_event := null; v_meta := '{}'; v_due := null;
    v_day := coalesce(nullif(v_op->>'occurred_on', '')::date, v_entry.entry_day,
                      public.user_today(v_user));

    if v_kind = 'create_project' then
      select id into v_project_id from public.projects
       where user_id = v_user and lower(name) = lower(v_op->>'new_project_name');
      if v_project_id is null then
        insert into public.projects (user_id, name) values (v_user, v_op->>'new_project_name')
        returning id into v_project_id;
      end if;
      v_new_projects := v_new_projects || jsonb_build_object(lower(v_op->>'new_project_name'), v_project_id);
      v_count := v_count + 1;
      continue;
    end if;

    -- Project: given id, else a project created earlier in this batch.
    v_project_id := nullif(v_op->>'project_id', '')::uuid;
    if v_project_id is null and coalesce(v_op->>'new_project_name', '') <> '' then
      v_project_id := (v_new_projects->>lower(v_op->>'new_project_name'))::uuid;
    end if;
    if v_project_id is not null and not exists
       (select 1 from public.projects where id = v_project_id and user_id = v_user) then
      raise exception 'unknown project %', v_project_id using errcode = 'PT400';
    end if;

    -- Learn: an existing project heard under another name ("Sakshi app") keeps that name as an alias,
    -- so the next debrief's context and the word matcher recognise it straight away.
    if nullif(v_op->>'project_id', '') is not null and coalesce(v_op->>'new_project_name', '') <> '' then
      update public.projects
         set aliases = array_append(aliases, v_op->>'new_project_name')
       where id = v_project_id
         and lower(name) <> lower(v_op->>'new_project_name')
         and not exists (select 1 from unnest(aliases) a where lower(a) = lower(v_op->>'new_project_name'));
    end if;

    -- Item: given id, else (plan_today) a task created earlier in this batch with the same title, else the open task
    -- with that title: a pick that names a task without its id used to make a second one. A card that names a project never
    -- takes another project's task: two clients can each have "Send the invoice".
    v_item_id := nullif(v_op->>'item_id', '')::uuid;
    if v_item_id is null and v_kind = 'plan_today' and coalesce(v_op->>'title', '') <> '' then
      v_item_id := (v_new_items->>lower(v_op->>'title'))::uuid;
      if v_item_id is null then
        select id into v_item_id from public.items
         where user_id = v_user and status = 'open' and lower(btrim(title)) = lower(btrim(v_op->>'title'))
           and (v_project_id is null or project_id is null or project_id = v_project_id)
         order by parent_id is not null, v_project_id is not null and project_id is null, started_at limit 1;
        v_named := v_named || coalesce(v_item_id::text, '');
      end if;
    end if;
    -- "Done, and again tomorrow": the finished task is named again, so its next copy is meant.
    if v_kind in ('plan_today', 'reschedule_item', 'drop_item') and v_next ? v_item_id::text then
      v_item_id := (v_next->>v_item_id::text)::uuid;
    end if;
    if v_item_id is not null then
      select * into v_item from public.items where id = v_item_id and user_id = v_user for update;
      if not found then
        raise exception 'unknown item %', v_item_id using errcode = 'PT400';
      end if;
      v_project_id := coalesce(v_project_id, v_item.project_id);
    end if;

    v_rename := case when v_kind in ('reschedule_item', 'plan_today') then btrim(coalesce(v_op->>'rename', '')) else '' end;

    -- Done or dropped already (said twice, or ticked since the debrief): nothing changes and no second line is logged. What
    -- this debrief finishes on more than one day keeps a line for each.
    if (v_kind = 'complete_item' and v_item.status = 'done'
        and (v_item.completed_at is distinct from now()
             or exists (select 1 from public.events
                         where entry_id = p_entry_id and item_id = v_item_id and type = 'done' and occurred_on = v_day)))
       or (v_kind = 'drop_item' and v_item.status = 'dropped') then
      v_count := v_count + 1;
      continue;
    end if;
    -- Work that is named again is wanted again: a dropped task opens. A done one stays done. So does one dropped after this
    -- was said (a debrief that waited); not when this batch dropped it (now()), nor under new words, which look for it.
    if v_kind in ('reschedule_item', 'plan_today') and v_item.status = 'dropped' then
      if v_rename = '' and v_item.last_touched_at > v_entry.created_at and v_item.last_touched_at < now() then
        v_count := v_count + 1;
        continue;
      end if;
      update public.items set status = 'open' where id = v_item_id;
    end if;
    -- The same work in new words (matchSameWork): its task goes on, first day and moves and all, under the new title. If it
    -- was ticked since the debrief was read, it stays done and the new words are new work: the plan isn't lost.
    if v_rename <> '' and v_item.status = 'done' then
      v_item_id := (v_new_items->>lower(v_rename))::uuid;
      if v_item_id is null then
        insert into public.items (user_id, project_id, title, source, created_from_entry)
        values (v_user, v_project_id, v_rename, 'debrief', p_entry_id) returning id into v_item_id;
        v_new_items := v_new_items || jsonb_build_object(lower(v_rename), v_item_id);
      end if;
      select * into v_item from public.items where id = v_item_id;
    elsif v_rename <> '' then
      update public.items set title = v_rename where id = v_item_id returning * into v_item;
    end if;

    v_text := coalesce(nullif(v_op->>'text', ''), nullif(v_op->>'title', ''), v_item.title, v_kind);

    case v_kind
      when 'create_item' then
        v_due := nullif(v_op->>'due_date', '')::date;
        -- The same words, made since this was said (by hand, or by an evening's second debrief): one piece of work, one task.
        select id into v_item_id from public.items
         where user_id = v_user and status = 'open' and parent_id is null and project_id is not distinct from v_project_id
           and lower(btrim(title)) = lower(btrim(v_op->>'title')) and started_at > v_entry.created_at
           and kind = case when v_op->>'kind' in ('task', 'commitment', 'goal') then v_op->>'kind' else 'task' end
           and created_from_entry is distinct from p_entry_id
         order by started_at limit 1;
        if v_item_id is not null then
          update public.items
             set due_date = coalesce(v_due, due_date), first_due_date = coalesce(first_due_date, v_due),
                 last_touched_at = now(), updated_at = now()
           where id = v_item_id;
          v_new_items := v_new_items || jsonb_build_object(lower(v_op->>'title'), v_item_id);
          v_count := v_count + 1;
          continue;
        end if;
        insert into public.items (user_id, project_id, title, kind, committed_to, due_date,
                                  first_due_date, source, created_from_entry)
        values (v_user, v_project_id, v_op->>'title',
                case when v_op->>'kind' in ('task', 'commitment', 'goal') then v_op->>'kind' else 'task' end,
                nullif(v_op->>'committed_to', ''), v_due, v_due, 'debrief', p_entry_id)
        returning id into v_item_id;
        v_new_items := v_new_items || jsonb_build_object(lower(v_op->>'title'), v_item_id);
        v_event := 'created'; v_text := v_op->>'title';

      when 'complete_item' then                  -- its open steps close too, as in update_task (keep them in step)
        update public.items set status = 'done', completed_at = now()
         where id = v_item_id or (parent_id = v_item_id and status = 'open' and id::text <> all (v_named));
        v_event := 'done'; v_text := v_item.title;
        if v_item.status = 'open' and v_item.repeat is not null then   -- "done" out loud used to end a repeat for good
          insert into public.items (user_id, title, project_id, parent_id, notes, due_date, first_due_date, due_time,
                                    starred, repeat, position, kind, committed_to, project_by_him, source, created_from_entry)
          values (v_user, v_item.title, v_item.project_id, v_item.parent_id, v_item.notes,
                  public.next_due(v_item, v_today, least(v_day, v_today)), public.next_due(v_item, v_today, least(v_day, v_today)),
                  v_item.due_time, v_item.starred, v_item.repeat, v_item.position, v_item.kind, v_item.committed_to,
                  v_item.project_by_him, 'debrief', p_entry_id)
          returning id into v_copy;
          v_next := v_next || jsonb_build_object(v_item_id::text, v_copy);
          update public.focus set item_id = v_copy      -- "again tomorrow, and it's done today": the pick came first
           where user_id = v_user and item_id = v_item_id and v_replaced ? day::text;
        end if;

      when 'reschedule_item' then
        v_due := nullif(v_op->>'due_date', '')::date;   -- set below

      when 'log_progress' then v_event := 'progress';
      when 'log_done'     then v_event := 'done';

      when 'flag_blocker' then
        update public.items set blocked = true where id = v_item_id;
        v_event := 'blocked';

      when 'drop_item' then                      -- its open steps go with it, or they'd be left behind as tasks
        update public.items set status = 'dropped'
         where id = v_item_id or (parent_id = v_item_id and status = 'open' and id::text <> all (v_named));
        v_event := 'dropped'; v_text := v_item.title;

      when 'plan_today' then
        if v_item_id is null then                -- a pick with no task behind it: create one, named by its title
          insert into public.items (user_id, project_id, title, source, created_from_entry)
          values (v_user, v_project_id, coalesce(nullif(btrim(v_op->>'title'), ''), v_text), 'debrief', p_entry_id)
          returning id into v_item_id;
        end if;
        -- Text that isn't the title again is what they said about the task (its points): it goes on top of the details,
        -- for the latest words are the ones that count, and nothing already there is lost.
        v_text := btrim(v_op->>'text', E' \n');
        update public.items
           set notes = case when btrim(coalesce(notes, ''), E' \n') = '' then v_text
                            else v_text || E'\n\n' || ltrim(notes, E' \n') end
         where id = v_item_id and v_text <> '' and position(v_text in coalesce(notes, '')) = 0
           and lower(v_text) not in (lower(btrim(title)), lower(btrim(coalesce(v_op->>'title', ''))));
        -- On a later day this batch's picks go first: the old ones make room, and get the places left at the end. Up to
        -- today a pick only adds: one more for tonight used to wipe the day's picks.
        if v_day > v_today and not v_replaced ? v_day::text then
          v_replaced := v_replaced || jsonb_build_object(v_day::text, (select coalesce(jsonb_agg(item_id order by rank), '[]')
                                                                         from public.focus where user_id = v_user and day = v_day));
          delete from public.focus where user_id = v_user and day = v_day;
        end if;
        if not exists (select 1 from public.focus where user_id = v_user and day = v_day and item_id = v_item_id) then
          select min(r) into v_rank from generate_series(1, 3) r
           where not exists (select 1 from public.focus where user_id = v_user and day = v_day and rank = r);
          if v_rank is not null then
            insert into public.focus (user_id, day, rank, item_id) values (v_user, v_day, v_rank, v_item_id);
          -- No place left: the day becomes its date (below) instead of the pick vanishing. Not when that day is over, nor
          -- for a finished task; and the later day of a promise, a goal or a repeat stays, it was given for a reason.
          elsif v_day >= v_today and v_item.status is distinct from 'done'
                and (v_item.due_date is null or v_item.due_date < v_day or (v_item.kind = 'task' and v_item.repeat is null)) then
            v_due := v_day;                      -- a move is logged on the debrief's day, not on the picked one
            v_day := coalesce(v_entry.entry_day, v_today);
            v_op := v_op - 'occurred_on';
          end if;
        end if;

      when 'log_decision' then
        v_event := 'decision';
        v_meta := jsonb_build_object('why', v_op->>'why', 'reopen_if', v_op->>'reopen_if');

      when 'log_win'      then v_event := 'win';
      when 'capture_idea' then v_event := 'idea';

      when 'create_note', 'append_to_note' then
        if v_kind = 'append_to_note' then
          select * into v_note from public.notes
           where id = nullif(v_op->>'note_id', '')::uuid and user_id = v_user and trashed_at is null
           for update;
        end if;
        if v_kind = 'create_note' or v_note.id is null then   -- new, or deleted since the review: the words still land
          insert into public.notes (id, user_id, title, body)
          values (gen_random_uuid(), v_user, coalesce(v_op->>'title', ''), coalesce(v_op->>'text', ''))
          returning * into v_note;
          v_text := coalesce(nullif(v_note.title, ''), left(v_note.body, 80));
        else
          perform set_config('sakshi.keep_version', 'on', true);   -- keep_note_version saves the old text
          -- Newer than the stored copy even if the phone's clock runs ahead, so every device takes this write.
          -- A note that ends in Markdown checkboxes gets one unticked box per line; any other note gets the
          -- text as a new paragraph.
          update public.notes
             set body = case
                   when btrim(v_note.body) = '' then v_op->>'text'
                   when v_note.body ~ '(^|\n)[ \t]*[-*+] \[[ xX]\][^\n]*\s*$' then
                     rtrim(v_note.body, E' \n') || coalesce((
                       select string_agg(E'\n- [ ] ' || t, '' order by n)
                         from (select btrim(regexp_replace(l, '^\s*(([-*+•]|\d+[.)])\s+)?(\[[ xX]?\]\s*)?', '')) as t, n
                                 from regexp_split_to_table(v_op->>'text', E'\n') with ordinality as s(l, n)) lines
                        where t <> ''), '')
                   else rtrim(v_note.body, E' \n') || E'\n\n' || (v_op->>'text') end,
                 updated_at = greatest(now(), v_note.updated_at + interval '1 millisecond')
           where id = v_note.id;
          v_text := 'Added to ' || coalesce(nullif(v_note.title, ''),
            nullif((select m.title from public.note_meta m where m.note_id = v_note.id), ''), 'a note');
        end if;
        v_event := 'note';
        v_meta := jsonb_build_object('note_id', v_note.id);
        v_note := null;

      else
        raise exception 'unknown op %', v_kind using errcode = 'PT400';
    end case;

    -- A task's new day, from reschedule_item or from a pick without a place.
    if v_kind in ('reschedule_item', 'plan_today') and v_due is not null then
      if v_item.due_date is not null and v_due > v_item.due_date then
        update public.items
           set due_date = v_due, times_pushed = times_pushed + 1,
               first_due_date = coalesce(first_due_date, v_item.due_date)
         where id = v_item_id;
        v_event := 'pushed'; v_text := v_item.title;
        v_meta := jsonb_build_object('from', v_item.due_date, 'to', v_due);
      else                                   -- earlier or first date: update quietly
        update public.items
           set due_date = v_due, first_due_date = coalesce(first_due_date, v_due)
         where id = v_item_id;
      end if;
    end if;

    if v_item_id is not null then
      update public.items set last_touched_at = now(), updated_at = now() where id = v_item_id;
    end if;

    if v_event is not null then
      insert into public.events (user_id, occurred_on, occurred_at, type, text, item_id, project_id,
                                 entry_id, source, meta)
      values (v_user, v_day,
              case when nullif(v_op->>'occurred_on', '') is null then now() end,
              v_event, v_text, v_item_id, v_project_id, p_entry_id, 'debrief', v_meta);
    end if;

    v_count := v_count + 1;
  end loop;

  -- A later day's old picks keep the places left, in their order: those still open that this batch gave no other day.
  for v_day, v_item_id in
    select d.key::date, i.id
      from jsonb_each(v_replaced) d, jsonb_array_elements_text(d.value) with ordinality old(id, n)
      join public.items i on i.id = old.id::uuid and i.status = 'open'
     where not exists (select 1 from jsonb_array_elements(p_ops) x
                        where x->>'item_id' = old.id
                          and (x->>'op' = 'reschedule_item' and x->>'due_date' not in ('', d.key)
                               or x->>'op' = 'plan_today' and x->>'occurred_on' is distinct from d.key))
     order by d.key, old.n
  loop
    if exists (select 1 from public.focus where user_id = v_user and day = v_day and item_id = v_item_id) then continue; end if;
    select count(*) + 1 into v_rank from public.focus where user_id = v_user and day = v_day;
    if v_rank <= 3 then
      insert into public.focus (user_id, day, rank, item_id) values (v_user, v_day, v_rank, v_item_id);
    else                                         -- no place left: the day becomes its date, as for a new pick
      update public.items set due_date = v_day, first_due_date = coalesce(first_due_date, v_day)
       where id = v_item_id and (due_date is null or due_date < v_day or (kind = 'task' and repeat is null));
    end if;
  end loop;

  update public.entries
     set status = 'applied', applied_at = now(), updated_at = now(),
         extraction = coalesce(extraction, '{}'::jsonb)
                      || jsonb_build_object('applied_ops', coalesce(p_ops, '[]'::jsonb))
   where id = p_entry_id;

  return jsonb_build_object('applied', v_count);
end;
$function$;

-- Its 'done' and complete_item above make the next copy the same way: keep them in step.
CREATE OR REPLACE FUNCTION public.update_task(p_item uuid, p jsonb)
 RETURNS items
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v public.items;
  v_day date := public.user_today((select auth.uid()));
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

  if coalesce((p->>'decided')::boolean, false) then
    update public.items set decided_pushes = times_pushed where id = p_item;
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
                                    repeat, position, kind, committed_to, project_by_him, source)
          values (v.title, v.project_id, v.parent_id, v.notes,
                  public.next_due(v, v_day, v_day), public.next_due(v, v_day, v_day),
                  v.due_time, v.starred, v.repeat, v.position, v.kind, v.committed_to, v.project_by_him, 'manual');
        end if;
      end if;
    when 'open' then
      if v.status = 'done' then
        -- The steps the tick closed open again with their task: they carry its very moment. One ticked before stays done.
        update public.items set status = 'open', completed_at = null
         where id = p_item or (parent_id = p_item and status = 'done' and completed_at = v.completed_at);
        -- The tick made a repeating task's next copy: while nobody has touched it, it goes again, or Undo leaves two.
        -- Both were written in one transaction, so the copy began at the very moment this one was done. Changed, picked,
        -- timed or given a step, it is theirs and stays. A debrief can finish two alike in one go, so the copy's day must fit
        -- this one's rhythm, and one goes at most. Dropped, not deleted: a debrief that waits may name it.
        if v.repeat is not null then
          update public.items set status = 'dropped', last_touched_at = now(), updated_at = now() where id = (
            select c.id from public.items c
             where c.user_id = v.user_id and c.id <> v.id and c.status = 'open'
               and c.started_at = v.completed_at and c.last_touched_at = c.started_at
               and (c.title, c.notes, c.repeat, c.project_id, c.parent_id, c.due_time)
                   is not distinct from (v.title, v.notes, v.repeat, v.project_id, v.parent_id, v.due_time)
               and (v.due_date is null or c.due_date = public.next_repeat(v.due_date, v.repeat, c.due_date))
               and not exists (select 1 from public.items s where s.parent_id = c.id)
               and not exists (select 1 from public.focus f where f.item_id = c.id)
               and not exists (select 1 from public.time_sessions t where t.item_id = c.id)
             order by c.due_date limit 1);
        end if;
        delete from public.events where item_id = p_item and type = 'done' and occurred_on = v_day;
        get diagnostics v_taken = row_count;
        if v_taken = 0 then v_event := 'note'; v_meta := jsonb_build_object('reopened', true); end if;
      end if;
    when 'dropped' then
      if v.status <> 'dropped' then
        update public.items set status = 'dropped', last_touched_at = now() where id = p_item or (parent_id = p_item and status = 'open');
        v_event := 'dropped';
      end if;
    when 'restore' then
      if v.status = 'dropped' then
        -- The steps that went with it come back with it: they carry its very moment.
        update public.items set status = 'open'
         where id = p_item or (parent_id = p_item and status = 'dropped' and last_touched_at = v.last_touched_at);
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
$function$;
