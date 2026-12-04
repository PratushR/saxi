-- L2 · the multi-user core (docs/DEPLOY_PLAN.md §3.1 and §4 L2, 2026-11-10).
-- Server-only data the user can read but never write (settings is user-writable, so a trial date there could be
-- extended from the browser console), a row set made at sign-up, each user's own time zone in the SQL that dates
-- things, and the time zone in the login token so the app knows it without a query.
-- Payment, referral, email and review tables come with the code that uses them (W1–W4).

-- Accounts: trial and referral facts. Read your own; only the server writes.
create table public.accounts (
  user_id uuid primary key references auth.users on delete cascade,
  trial_ends_at timestamptz,                 -- null = no trial clock (accounts made before launch)
  referral_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  referred_by uuid references auth.users on delete set null,
  country text,
  created_via text,                          -- the provider of the first sign-in: 'google', 'email'
  deletion_requested_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.accounts enable row level security;
create policy owner_read on public.accounts for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.accounts from authenticated, anon;

-- Profiles: the name a person goes by ({{name}} in prompts, reviews now, the community later). Only name and photo
-- are theirs to change.
create table public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  display_name text not null default '' check (length(display_name) <= 80),
  photo_url text check (photo_url is null or photo_url ~ '^https://'),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy owner_read on public.profiles for select to authenticated using (user_id = (select auth.uid()));
create policy owner_update on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.profiles from authenticated, anon;
grant update (display_name, photo_url) on public.profiles to authenticated;

-- Roles: admin (the owner) and later community moderators.
create table public.user_roles (
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('admin', 'moderator')),
  primary key (user_id, role)
);
alter table public.user_roles enable row level security;
create policy owner_read on public.user_roles for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.user_roles from authenticated, anon;

-- Usage caps: one counter per key ('user:<id>:ai', 'ip:<hash>:stt') and bucket (a day). Server only.
-- ponytail: old buckets are never deleted; a few hundred bytes per user per day. Prune in the tick's cleanup past ~1k users.
create table public.usage_counters (
  key text not null,
  bucket text not null,
  n numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (key, bucket)
);
alter table public.usage_counters enable row level security;
revoke all on public.usage_counters from authenticated, anon;

-- Adds p_amount to a counter unless it already reached p_cap; true = allowed.
create function public.take_quota(p_key text, p_bucket text, p_amount numeric, p_cap numeric)
returns boolean language sql volatile set search_path = '' as $$
  with up as (
    insert into public.usage_counters as u (key, bucket, n) values (p_key, p_bucket, p_amount)
    on conflict (key, bucket) do update set n = u.n + excluded.n, updated_at = now() where u.n < p_cap
    returning 1)
  select exists (select 1 from up);
$$;
revoke execute on function public.take_quota(text, text, numeric, numeric) from public, anon, authenticated;
grant execute on function public.take_quota(text, text, numeric, numeric) to service_role;

-- Settings: new people get their browser's zone at sign-up (UTC if it's missing), and a short "about me" that
-- prompts read as {{about}}.
alter table public.settings alter column timezone set default 'UTC';
alter table public.settings add column about text not null default '' check (length(about) <= 1000);

-- A user's "today": their own zone, days ending at 04:00 (lib/time.ts). An unknown zone counts as UTC.
create function public.user_today(p_user uuid)
returns date language plpgsql stable set search_path = '' as $$
declare
  v_tz text;
begin
  select timezone into v_tz from public.settings where user_id = p_user;
  return ((now() at time zone coalesce(v_tz, 'UTC')) - interval '4 hours')::date;
exception when invalid_parameter_value then
  return ((now() at time zone 'UTC') - interval '4 hours')::date;
end $$;

-- New sign-up: settings (zone from the browser, passed as user metadata), profile (name from Google, else the
-- email's first part) and account (a 14-day trial).
create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_tz text := new.raw_user_meta_data->>'timezone';
begin
  if v_tz is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then
    v_tz := 'UTC';
  end if;
  insert into public.settings (user_id, timezone) values (new.id, v_tz) on conflict (user_id) do nothing;
  insert into public.profiles (user_id, display_name)
  values (new.id, left(coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), nullif(new.raw_user_meta_data->>'name', ''),
                                split_part(coalesce(new.email, ''), '@', 1)), 80))
  on conflict (user_id) do nothing;
  insert into public.accounts (user_id, trial_ends_at, created_via)
  values (new.id, now() + interval '14 days', coalesce(new.raw_app_meta_data->>'provider', 'email'))
  on conflict (user_id) do nothing;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Everyone here before launch is the owner: no trial clock, admin.
insert into public.profiles (user_id, display_name)
select id, left(coalesce(nullif(raw_user_meta_data->>'full_name', ''), split_part(coalesce(email, ''), '@', 1)), 80) from auth.users
on conflict (user_id) do nothing;
insert into public.accounts (user_id, trial_ends_at, created_via) select id, null, 'seed' from auth.users
on conflict (user_id) do nothing;
insert into public.user_roles (user_id, role) select id, 'admin' from auth.users on conflict do nothing;

-- The login token carries the user's time zone (claim "tz"), so server code and the phone date things in it
-- without a query. A failure here must never block a sign-in: it returns the token unchanged.
create function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_tz text;
begin
  select timezone into v_tz from public.settings where user_id = (event->>'user_id')::uuid;
  if v_tz is null then return event; end if;
  return jsonb_set(event, '{claims,tz}', to_jsonb(v_tz));
exception when others then
  return event;
end $$;
revoke execute on function public.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
grant select (user_id, timezone) on public.settings to supabase_auth_admin;
create policy auth_admin_read on public.settings for select to supabase_auth_admin using (true);

-- The three functions that dated things in Asia/Kolkata now use the user's own day.
CREATE OR REPLACE FUNCTION public.apply_extraction(p_entry_id uuid, p_ops jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$;


CREATE OR REPLACE FUNCTION public.create_task(p jsonb)
 RETURNS items
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v public.items;
  v_day date := public.user_today((select auth.uid()));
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
$function$;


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
$function$;


