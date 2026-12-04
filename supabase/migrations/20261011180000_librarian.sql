-- Notes v2 step 1 (docs/NOTES_PLAN.md): the librarian. Pratush's words stay in `notes`; what the librarian
-- (/note-lib in Claude Code) works out lives beside them: topics and threads, a title, links, who filed what.
-- It writes only through apply_librarian_plan() (service role, one transaction per tidy), and every tidy can
-- be undone from its before-images.

create table public.note_topics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  kind text not null default 'topic' check (kind in ('topic', 'thread')),
  name text not null check (btrim(name) <> ''),
  summary text not null default '',                  -- Markdown; links to notes are [Title](note:<uuid>)
  sources uuid[] not null default '{}',              -- notes the summary draws on; a thread's member notes
  summary_at timestamptz,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index note_topics_name on public.note_topics (user_id, kind, lower(name));

create table public.note_meta (
  note_id uuid primary key references public.notes on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  topic_id uuid references public.note_topics on delete set null,
  topic_by text not null default 'librarian' check (topic_by in ('librarian', 'you')),
  title text not null default '',                    -- the librarian's title; the note's own title wins
  related uuid[] not null default '{}',              -- always two-way
  seen_at timestamptz,                               -- the note's updated_at when the librarian last read it
  filed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index note_meta_topic on public.note_meta (topic_id);

create table public.librarian_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  ran_at timestamptz not null default now(),
  plan jsonb not null,
  undo jsonb not null,                               -- {notes, meta, topics}: id -> row before the run (null = created)
  report jsonb not null,
  undone_at timestamptz
);
create index librarian_runs_user on public.librarian_runs (user_id, ran_at desc);

alter table public.note_topics enable row level security;
alter table public.note_meta enable row level security;
alter table public.librarian_runs enable row level security;
create policy owner_read on public.note_topics for select to authenticated using (user_id = (select auth.uid()));
create policy owner_read on public.note_meta for select to authenticated using (user_id = (select auth.uid()));
create policy owner_read on public.librarian_runs for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.note_topics, public.note_meta, public.librarian_runs from anon, authenticated;
grant select on public.note_topics, public.note_meta, public.librarian_runs to authenticated;   -- writes: functions below

alter publication supabase_realtime add table public.note_topics, public.note_meta, public.librarian_runs;

-- One tidy, in one transaction. Ops run topics first (so `file` can use a topic made in the same plan by its
-- ref), then the rest in order, then `seen` last (so a note this plan merged into is marked read as merged).
-- Before touching a row it keeps the row as it was, once, for undo_librarian_run().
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
                 "merged": 0, "archived": 0, "topics_archived": 0, "seen": 0, "kept_your_title": 0, "kept_your_topic": 0}';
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
        if v_into.items is not null or v_from.items is not null then
          raise exception 'checklists aren''t merged' using errcode = 'PT400';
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

revoke all on function public.apply_librarian_plan(uuid, jsonb) from public, anon, authenticated;

-- Puts back every row a tidy touched, as it was before the tidy. Topics it made are deleted; a note whose text
-- it changed keeps its current text as a version first. Only the newest tidy that isn't undone can be undone,
-- so an older undo never wipes out a newer tidy's work. The app (signed in) and the tools (service role) call it.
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
       set title = v_note.title, body = v_note.body, items = v_note.items, archived = v_note.archived,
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

revoke all on function public.undo_librarian_run(uuid) from public, anon;
grant execute on function public.undo_librarian_run(uuid) to authenticated;

-- The app's Change topic: a topic he picks is his, and the librarian leaves it alone. No topic hands the note
-- back to the librarian.
create or replace function public.set_note_topic(p_note uuid, p_topic uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.notes where id = p_note and user_id = auth.uid()) then
    raise exception 'note not found' using errcode = 'PT404';
  end if;
  if p_topic is not null and not exists (select 1 from public.note_topics where id = p_topic and user_id = auth.uid()) then
    raise exception 'topic not found' using errcode = 'PT404';
  end if;
  insert into public.note_meta (note_id, user_id, topic_id, topic_by, filed_at)
  values (p_note, auth.uid(), p_topic, case when p_topic is null then 'librarian' else 'you' end, now())
  on conflict (note_id) do update
    set topic_id = excluded.topic_id, topic_by = excluded.topic_by, filed_at = excluded.filed_at, updated_at = now();
end;
$$;

revoke all on function public.set_note_topic(uuid, uuid) from public, anon;
grant execute on function public.set_note_topic(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
