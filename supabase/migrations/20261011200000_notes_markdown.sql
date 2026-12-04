-- Notes v2 step 2 (docs/NOTES_PLAN.md): notes are Markdown. Checklists are Markdown checkboxes inside the body, and
-- colours, labels and pins go. This migration only rewrites the functions so none of them reads those columns;
-- 20261011210000_drop_note_styles.sql drops the columns once the app that no longer sends them is deployed.
-- Also: the librarian's `unfile` op (a topic needs 3 notes; smaller groups wait under Other notes).

-- Whole notes from the phone's outbox; an older write never overwrites a newer one. Extra keys an old app still
-- sends (color, labels, pinned, items) are ignored.
create or replace function public.save_notes(p_notes jsonb)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.notes as n
    (id, title, body, archived, trashed_at, voice, voice_text, status, error, models, created_at, updated_at)
  select r.id, coalesce(r.title, ''), coalesce(r.body, ''), coalesce(r.archived, false), r.trashed_at,
    coalesce(r.voice, false), r.voice_text, r.status, r.error, r.models,
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.notes, p_notes) r
  on conflict (id) do update set
    title = excluded.title, body = excluded.body, archived = excluded.archived, trashed_at = excluded.trashed_at,
    voice = excluded.voice, voice_text = excluded.voice_text, status = excluded.status, error = excluded.error,
    models = excluded.models, updated_at = excluded.updated_at
  where n.updated_at <= excluded.updated_at;
$$;

-- A version is the text before an edit that comes 10+ minutes after the previous one, or before any change
-- Sakshi or the librarian makes (sakshi.keep_version).
create or replace function public.keep_note_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.title, old.body) is distinct from (new.title, new.body)
     and (new.updated_at - old.updated_at >= interval '10 minutes'
          or current_setting('sakshi.keep_version', true) = 'on') then
    insert into public.note_versions (note_id, user_id, title, body, saved_at)
    values (old.id, old.user_id, old.title, old.body, old.updated_at)
    on conflict (note_id, saved_at) do nothing;
  end if;
  return new;
end;
$$;

-- Puts a version's text back; the current text is kept as a version first, so a restore can be undone.
create or replace function public.restore_note_version(p_version uuid)
returns public.notes
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.note_versions;
  n public.notes;
begin
  select * into v from public.note_versions where id = p_version and user_id = auth.uid();
  if not found then
    raise exception 'version not found';
  end if;
  insert into public.note_versions (note_id, user_id, title, body, saved_at)
  select id, user_id, title, body, updated_at from public.notes where id = v.note_id and user_id = auth.uid()
  on conflict (note_id, saved_at) do nothing;
  update public.notes set title = v.title, body = v.body, updated_at = now()
  where id = v.note_id and user_id = auth.uid()
  returning * into n;
  return n;
end;
$$;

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

create or replace function public.apply_librarian_plan(p_user uuid, p_plan jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_op jsonb;
  v_kind text;
  v_ids uuid[];
  v_id uuid;
  v_other uuid;
  v_topic uuid;
  v_into public.notes;
  v_from public.notes;
  v_refs jsonb := '{}';                               -- ref -> topic id
  v_undo jsonb := '{"notes": {}, "meta": {}, "topics": {}}';
  v_n jsonb := '{"titled": 0, "filed": 0, "linked": 0, "topics_created": 0, "topics_changed": 0, "summaries": 0,
                 "merged": 0, "archived": 0, "topics_archived": 0, "seen": 0, "kept_your_title": 0, "kept_your_topic": 0, "unfiled": 0}';
  v_connections jsonb := '[]';
  v_run uuid;
  v_report jsonb;
begin
  if p_user is null then
    raise exception 'no user' using errcode = 'PT400';
  end if;
  perform set_config('sakshi.keep_version', 'on', true);    -- a merge keeps the note's old text as a version

  for v_op in
    select value from jsonb_array_elements(coalesce(p_plan->'ops', '[]')) with ordinality as o(value, n)
    order by case value->>'op' when 'topic' then 0 when 'seen' then 2 else 1 end, n
  loop
    v_kind := v_op->>'op';

    -- Every note this op touches must be his; its note_meta row is kept as it was, then made to exist.
    v_ids := case v_kind
      when 'title' then array[(v_op->>'note_id')::uuid]
      when 'file' then array[(v_op->>'note_id')::uuid]
      when 'unfile' then array[(v_op->>'note_id')::uuid]
      when 'link' then array[(v_op->>'a')::uuid, (v_op->>'b')::uuid]
      when 'merge' then array[(v_op->>'into')::uuid, (v_op->>'from')::uuid]   -- then the copy's links, for the kept note
        || array(select r from public.note_meta m, unnest(m.related) r
                  where m.note_id = (v_op->>'from')::uuid and r <> (v_op->>'into')::uuid
                    and exists (select 1 from public.notes x where x.id = r))
      when 'archive' then array[(v_op->>'note_id')::uuid]
      when 'seen' then array(select jsonb_array_elements_text(coalesce(v_op->'note_ids', '[]'))::uuid)
      else '{}' end;
    foreach v_id in array v_ids loop
      if not exists (select 1 from public.notes where id = v_id and user_id = p_user) then
        raise exception 'unknown note %', v_id using errcode = 'PT400';
      end if;
      if not v_undo->'meta' ? v_id::text then
        v_undo := jsonb_set(v_undo, array['meta', v_id::text],
                            coalesce((select to_jsonb(m) from public.note_meta m where m.note_id = v_id), 'null'));
      end if;
      insert into public.note_meta (note_id, user_id) values (v_id, p_user) on conflict (note_id) do nothing;
    end loop;

    -- A topic named by id or by a ref made earlier in this plan.
    if v_kind in ('file', 'archive_topic') then
      v_topic := coalesce((v_refs->>(v_op->>'topic'))::uuid,
                          (select id from public.note_topics where user_id = p_user and id::text = v_op->>'topic'));
      if v_topic is null then
        raise exception 'unknown topic %', v_op->>'topic' using errcode = 'PT400';
      end if;
    end if;

    case v_kind
      when 'topic' then
        -- By id, else the same name and kind (so a re-run doesn't make a twin), else a new one.
        select id into v_topic from public.note_topics
         where user_id = p_user and (id::text = v_op->>'id'
               or (v_op->>'id' is null and kind = coalesce(v_op->>'kind', 'topic') and lower(name) = lower(btrim(v_op->>'name'))));
        if v_topic is null and v_op->>'id' is not null then
          raise exception 'unknown topic %', v_op->>'id' using errcode = 'PT400';
        end if;
        if v_topic is null then
          insert into public.note_topics (user_id, kind, name, summary, sources, summary_at)
          values (p_user, coalesce(v_op->>'kind', 'topic'), btrim(v_op->>'name'), coalesce(v_op->>'summary', ''),
                  coalesce(array(select jsonb_array_elements_text(v_op->'sources')::uuid), '{}'),
                  case when v_op ? 'summary' then now() end)
          returning id into v_topic;
          v_undo := jsonb_set(v_undo, array['topics', v_topic::text], 'null');
          v_n := jsonb_set(v_n, '{topics_created}', to_jsonb((v_n->>'topics_created')::int + 1));
        else
          if not v_undo->'topics' ? v_topic::text then
            v_undo := jsonb_set(v_undo, array['topics', v_topic::text],
                                (select to_jsonb(t) from public.note_topics t where t.id = v_topic));
          end if;
          update public.note_topics
             set name = case when v_op ? 'id' then btrim(v_op->>'name') else name end,   -- renames only by id
                 summary = case when v_op ? 'summary' then v_op->>'summary' else summary end,
                 summary_at = case when v_op ? 'summary' then now() else summary_at end,
                 sources = case when v_op ? 'sources'
                                then array(select jsonb_array_elements_text(v_op->'sources')::uuid) else sources end,
                 archived = false, updated_at = now()
           where id = v_topic;
          v_n := jsonb_set(v_n, '{topics_changed}', to_jsonb((v_n->>'topics_changed')::int + 1));
        end if;
        if v_op ? 'summary' then
          v_n := jsonb_set(v_n, '{summaries}', to_jsonb((v_n->>'summaries')::int + 1));
        end if;
        if coalesce(v_op->>'ref', '') <> '' then
          v_refs := v_refs || jsonb_build_object(v_op->>'ref', v_topic);
        end if;

      when 'title' then
        -- A title he wrote always wins.
        if exists (select 1 from public.notes where id = v_ids[1] and btrim(title) <> '') then
          v_n := jsonb_set(v_n, '{kept_your_title}', to_jsonb((v_n->>'kept_your_title')::int + 1));
        else
          update public.note_meta set title = btrim(v_op->>'title'), updated_at = now() where note_id = v_ids[1];
          v_n := jsonb_set(v_n, '{titled}', to_jsonb((v_n->>'titled')::int + 1));
        end if;

      when 'file' then
        -- A note whose topic he picked stays where he put it.
        update public.note_meta set topic_id = v_topic, filed_at = now(), updated_at = now()
         where note_id = v_ids[1] and topic_by = 'librarian';
        if found then
          v_n := jsonb_set(v_n, '{filed}', to_jsonb((v_n->>'filed')::int + 1));
        else
          v_n := jsonb_set(v_n, '{kept_your_topic}', to_jsonb((v_n->>'kept_your_topic')::int + 1));
        end if;

      when 'unfile' then
        -- Back to Other notes (a topic needs 3 notes); a topic he picked stays.
        update public.note_meta set topic_id = null, filed_at = null, updated_at = now()
         where note_id = v_ids[1] and topic_by = 'librarian' and topic_id is not null;
        if found then
          v_n := jsonb_set(v_n, '{unfiled}', to_jsonb((v_n->>'unfiled')::int + 1));
        end if;

      when 'link' then
        if v_ids[1] = v_ids[2] then
          raise exception 'a note can''t link to itself' using errcode = 'PT400';
        end if;
        update public.note_meta set related = array_append(related, v_ids[2]), updated_at = now()
         where note_id = v_ids[1] and not v_ids[2] = any(related);
        update public.note_meta set related = array_append(related, v_ids[1]), updated_at = now()
         where note_id = v_ids[2] and not v_ids[1] = any(related);
        v_n := jsonb_set(v_n, '{linked}', to_jsonb((v_n->>'linked')::int + 1));
        v_connections := v_connections || jsonb_build_array(jsonb_build_object('a', v_ids[1], 'b', v_ids[2], 'why', v_op->>'why'));

      when 'merge' then
        -- Every word of both notes, in order: the copy's title and text go under the kept note's text; the copy
        -- goes to Trash; the kept note's links grow by the copy's.
        select * into v_into from public.notes where id = v_ids[1] for update;
        select * into v_from from public.notes where id = v_ids[2] for update;
        if v_into.id = v_from.id or v_into.trashed_at is not null or v_from.trashed_at is not null then
          raise exception 'merge needs two different notes outside the Trash' using errcode = 'PT400';
        end if;
        foreach v_id in array array[v_into.id, v_from.id] loop
          if not v_undo->'notes' ? v_id::text then
            v_undo := jsonb_set(v_undo, array['notes', v_id::text], (select to_jsonb(x) from public.notes x where x.id = v_id));
          end if;
        end loop;
        update public.notes
           set body = concat_ws(E'\n\n', nullif(rtrim(v_into.body, E' \n'), ''),
                                nullif(concat_ws(E'\n', nullif(btrim(v_from.title), ''), nullif(btrim(v_from.body, E' \n'), '')), '')),
               updated_at = greatest(now(), v_into.updated_at + interval '1 millisecond')
         where id = v_into.id;
        update public.notes
           set trashed_at = now(), updated_at = greatest(now(), v_from.updated_at + interval '1 millisecond')
         where id = v_from.id;
        foreach v_other in array coalesce(v_ids[3:], '{}') loop
          update public.note_meta set related = array_append(related, v_other), updated_at = now()
           where note_id = v_into.id and not v_other = any(related);
          update public.note_meta set related = array_append(related, v_into.id), updated_at = now()
           where note_id = v_other and not v_into.id = any(related);
        end loop;
        v_n := jsonb_set(v_n, '{merged}', to_jsonb((v_n->>'merged')::int + 1));

      when 'archive' then
        if not v_undo->'notes' ? v_ids[1]::text then
          v_undo := jsonb_set(v_undo, array['notes', v_ids[1]::text], (select to_jsonb(x) from public.notes x where x.id = v_ids[1]));
        end if;
        update public.notes set archived = true, updated_at = greatest(now(), updated_at + interval '1 millisecond')
         where id = v_ids[1] and not archived;
        v_n := jsonb_set(v_n, '{archived}', to_jsonb((v_n->>'archived')::int + 1));

      when 'archive_topic' then
        if not v_undo->'topics' ? v_topic::text then
          v_undo := jsonb_set(v_undo, array['topics', v_topic::text], (select to_jsonb(t) from public.note_topics t where t.id = v_topic));
        end if;
        update public.note_topics set archived = true, updated_at = now() where id = v_topic;
        v_n := jsonb_set(v_n, '{topics_archived}', to_jsonb((v_n->>'topics_archived')::int + 1));

      when 'seen' then
        update public.note_meta m set seen_at = n.updated_at, updated_at = now()
          from public.notes n where n.id = m.note_id and m.note_id = any(v_ids);
        v_n := jsonb_set(v_n, '{seen}', to_jsonb((v_n->>'seen')::int + cardinality(v_ids)));

      else
        raise exception 'unknown op %', v_kind using errcode = 'PT400';
    end case;
  end loop;

  v_report := jsonb_build_object('counts', v_n, 'connections', v_connections, 'meta', coalesce(p_plan->'meta', '{}'));
  insert into public.librarian_runs (user_id, plan, undo, report)
  values (p_user, p_plan, v_undo, v_report)
  returning id into v_run;
  return v_report || jsonb_build_object('run_id', v_run);
end;
$$;

create or replace function public.undo_librarian_run(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.librarian_runs;
  v_key text;
  v_row jsonb;
  v_note public.notes;
  v_meta public.note_meta;
  v_topic public.note_topics;
begin
  select * into r from public.librarian_runs
   where id = p_run and (auth.uid() is null or user_id = auth.uid()) for update;
  if not found then
    raise exception 'tidy not found' using errcode = 'PT404';
  end if;
  if r.undone_at is not null then
    raise exception 'that tidy is already undone' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.librarian_runs
              where user_id = r.user_id and ran_at > r.ran_at and undone_at is null) then
    raise exception 'undo the newer tidy first' using errcode = 'PT409';
  end if;
  perform set_config('sakshi.keep_version', 'on', true);

  -- Topics it made go first, so a topic it renamed can take its old name back.
  delete from public.note_topics
   where user_id = r.user_id and id in (select key::uuid from jsonb_each(r.undo->'topics') where value = 'null');

  for v_key, v_row in select key, value from jsonb_each(r.undo->'topics') where value <> 'null' loop
    v_topic := jsonb_populate_record(null::public.note_topics, v_row);
    update public.note_topics
       set kind = v_topic.kind, name = v_topic.name, summary = v_topic.summary, sources = v_topic.sources,
           summary_at = v_topic.summary_at, archived = v_topic.archived, updated_at = now()
     where id = v_topic.id and user_id = r.user_id;
  end loop;

  for v_key, v_row in select key, value from jsonb_each(r.undo->'notes') loop
    v_note := jsonb_populate_record(null::public.notes, v_row);
    update public.notes
       set title = v_note.title, body = v_note.body, archived = v_note.archived,
           trashed_at = v_note.trashed_at, updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where id = v_note.id and user_id = r.user_id;
  end loop;

  delete from public.note_meta
   where user_id = r.user_id and note_id in (select key::uuid from jsonb_each(r.undo->'meta') where value = 'null');
  for v_key, v_row in select key, value from jsonb_each(r.undo->'meta') where value <> 'null' loop
    v_meta := jsonb_populate_record(null::public.note_meta, v_row);
    update public.note_meta
       set topic_id = (select id from public.note_topics where id = v_meta.topic_id), topic_by = v_meta.topic_by,
           title = v_meta.title, related = v_meta.related, seen_at = v_meta.seen_at, filed_at = v_meta.filed_at,
           updated_at = now()
     where note_id = v_meta.note_id and user_id = r.user_id;
  end loop;

  update public.librarian_runs set undone_at = now() where id = r.id;
  return jsonb_build_object('run_id', r.id, 'notes', (select count(*) from jsonb_object_keys(r.undo->'notes')),
    'meta', (select count(*) from jsonb_object_keys(r.undo->'meta')),
    'topics', (select count(*) from jsonb_object_keys(r.undo->'topics')));
end;
$$;

notify pgrst, 'reload schema';
