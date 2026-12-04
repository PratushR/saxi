-- Assistant step 1 (docs/ASSISTANT_PLAN.md): a debrief can file into notes. apply_extraction learns
-- create_note and append_to_note, and a note Sakshi adds to always keeps its old text as a version.

-- A version is kept after a 10-minute pause in editing (20261011140000_note_versions.sql), and always when
-- the transaction sets sakshi.keep_version (apply_extraction does), so every change Sakshi makes can be undone.
create or replace function public.keep_note_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.title, old.body, old.items) is distinct from (new.title, new.body, new.items)
     and (new.updated_at - old.updated_at >= interval '10 minutes'
          or current_setting('sakshi.keep_version', true) = 'on') then
    insert into public.note_versions (note_id, user_id, title, body, items, saved_at)
    values (old.id, old.user_id, old.title, old.body, old.items, old.updated_at)
    on conflict (note_id, saved_at) do nothing;
  end if;
  return new;
end;
$$;

-- apply_extraction: write the approved ops for one entry in a single transaction.
-- Refuses a second apply (PT409 -> HTTP 409). user_id comes from the entry row, so it is
-- correct both under RLS (the phone) and under the service role (tools).
create or replace function public.apply_extraction(p_entry_id uuid, p_ops jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_entry public.entries;
  v_user uuid;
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
  v_next_rank jsonb := '{}';     -- day -> next focus rank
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

  for v_op in select value from jsonb_array_elements(coalesce(p_ops, '[]'::jsonb)) loop
    v_kind := v_op->>'op';
    v_item := null; v_event := null; v_meta := '{}';
    v_day := coalesce(nullif(v_op->>'occurred_on', '')::date, v_entry.entry_day,
                      ((now() at time zone 'Asia/Kolkata') - interval '4 hours')::date);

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

    -- Item: given id, else (plan_today) a task created earlier in this batch with the same title.
    v_item_id := nullif(v_op->>'item_id', '')::uuid;
    if v_item_id is null and v_kind = 'plan_today' and coalesce(v_op->>'title', '') <> '' then
      v_item_id := (v_new_items->>lower(v_op->>'title'))::uuid;
    end if;
    if v_item_id is not null then
      select * into v_item from public.items where id = v_item_id and user_id = v_user for update;
      if not found then
        raise exception 'unknown item %', v_item_id using errcode = 'PT400';
      end if;
      v_project_id := coalesce(v_project_id, v_item.project_id);
    end if;

    v_text := coalesce(nullif(v_op->>'text', ''), nullif(v_op->>'title', ''), v_item.title, v_kind);

    case v_kind
      when 'create_item' then
        v_due := nullif(v_op->>'due_date', '')::date;
        insert into public.items (user_id, project_id, title, kind, committed_to, due_date,
                                  first_due_date, source, created_from_entry)
        values (v_user, v_project_id, v_op->>'title',
                case when v_op->>'kind' in ('task', 'commitment', 'goal') then v_op->>'kind' else 'task' end,
                nullif(v_op->>'committed_to', ''), v_due, v_due, 'debrief', p_entry_id)
        returning id into v_item_id;
        v_new_items := v_new_items || jsonb_build_object(lower(v_op->>'title'), v_item_id);
        v_event := 'created'; v_text := v_op->>'title';

      when 'complete_item' then
        update public.items set status = 'done', completed_at = now() where id = v_item_id;
        v_event := 'done'; v_text := v_item.title;

      when 'reschedule_item' then
        v_due := nullif(v_op->>'due_date', '')::date;
        if v_due is not null then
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

      when 'log_progress' then v_event := 'progress';
      when 'log_done'     then v_event := 'done';

      when 'flag_blocker' then
        update public.items set blocked = true where id = v_item_id;
        v_event := 'blocked';

      when 'drop_item' then
        update public.items set status = 'dropped' where id = v_item_id;
        v_event := 'dropped'; v_text := v_item.title;

      when 'plan_today' then
        if v_item_id is null then                -- a pick with no task behind it: create one
          insert into public.items (user_id, project_id, title, source, created_from_entry)
          values (v_user, v_project_id, v_text, 'debrief', p_entry_id)
          returning id into v_item_id;
        end if;
        if not v_next_rank ? v_day::text then     -- first pick for this day replaces the old ones
          delete from public.focus where user_id = v_user and day = v_day;
          v_next_rank := v_next_rank || jsonb_build_object(v_day::text, 1);
        end if;
        v_rank := (v_next_rank->>v_day::text)::int;
        if v_rank <= 3 then
          insert into public.focus (user_id, day, rank, item_id) values (v_user, v_day, v_rank, v_item_id);
          v_next_rank := v_next_rank || jsonb_build_object(v_day::text, v_rank + 1);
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
          if v_note.items is not null then        -- a checklist gets one unticked item per line
            update public.notes
               set items = v_note.items || coalesce((
                     select jsonb_agg(jsonb_build_object('text', t, 'done', false) order by n)
                       from (select btrim(regexp_replace(l, '^\s*([-*•]|\d+[.)]|\[ ?\])\s*', '')) as t, n
                               from regexp_split_to_table(v_op->>'text', E'\n') with ordinality as s(l, n)) lines
                      where t <> ''), '[]'::jsonb),
                   updated_at = greatest(now(), v_note.updated_at + interval '1 millisecond')
             where id = v_note.id;
          else
            update public.notes
               set body = case when btrim(v_note.body) = '' then v_op->>'text'
                               else rtrim(v_note.body, E' \n') || E'\n\n' || (v_op->>'text') end,
                   updated_at = greatest(now(), v_note.updated_at + interval '1 millisecond')
             where id = v_note.id;
          end if;
          v_text := 'Added to ' || coalesce(nullif(v_note.title, ''), 'a note');
        end if;
        v_event := 'note';
        v_meta := jsonb_build_object('note_id', v_note.id);
        v_note := null;

      else
        raise exception 'unknown op %', v_kind using errcode = 'PT400';
    end case;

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

  update public.entries
     set status = 'applied', applied_at = now(), updated_at = now(),
         extraction = coalesce(extraction, '{}'::jsonb)
                      || jsonb_build_object('applied_ops', coalesce(p_ops, '[]'::jsonb))
   where id = p_entry_id;

  return jsonb_build_object('applied', v_count);
end;
$$;
