-- W5, the full security audit (compliance/security-review-2026-11-21.md). Part 1 of 2: guards the code that is live
-- today already meets, so this runs BEFORE the app deploy. Part 2 (20261127130000) takes things away and runs after.

-- ---- A row can only point at its owner's own rows -----------------------------------------------------------------
-- The row rules checked only user_id, and the foreign keys accept anyone's id. So a person could point one of their
-- rows (a pick, a session, a task, a ledger line) at another person's task, project, recording or review, if they
-- knew its id. Their own login then showed nothing (the rules hide the other row), but the server's jobs read through
-- such pointers with the server key: the other person's task title would land in their prompt.
-- Triggers, not row rules: they also hold for the server's own writes, and a rule on items can't look at items.
-- Each runs as whoever writes: a signed-in person sees only their own rows there, the server sees all and compares owners.
create function public.own_pointers_focus() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.items i where i.id = new.item_id and i.user_id = new.user_id) then
    raise exception 'a pick points at one of its own person''s tasks' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger own_pointers before insert or update of user_id, item_id on public.focus
  for each row execute function public.own_pointers_focus();

create function public.own_pointers_time_sessions() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.item_id is not null and not exists (select 1 from public.items i where i.id = new.item_id and i.user_id = new.user_id) then
    raise exception 'a session points at one of its own person''s tasks' using errcode = '23514';
  end if;
  if new.project_id is not null and not exists (select 1 from public.projects p where p.id = new.project_id and p.user_id = new.user_id) then
    raise exception 'a session points at one of its own person''s projects' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger own_pointers before insert or update of user_id, item_id, project_id on public.time_sessions
  for each row execute function public.own_pointers_time_sessions();

create function public.own_pointers_items() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.project_id is not null and not exists (select 1 from public.projects p where p.id = new.project_id and p.user_id = new.user_id) then
    raise exception 'a task points at one of its own person''s projects' using errcode = '23514';
  end if;
  if new.parent_id is not null and not exists (select 1 from public.items i where i.id = new.parent_id and i.user_id = new.user_id) then
    raise exception 'a step belongs to one of its own person''s tasks' using errcode = '23514';
  end if;
  if new.created_from_entry is not null and not exists (select 1 from public.entries e where e.id = new.created_from_entry and e.user_id = new.user_id) then
    raise exception 'a task points at one of its own person''s recordings' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger own_pointers before insert or update of user_id, project_id, parent_id, created_from_entry on public.items
  for each row execute function public.own_pointers_items();

create function public.own_pointers_events() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.item_id is not null and not exists (select 1 from public.items i where i.id = new.item_id and i.user_id = new.user_id) then
    raise exception 'a ledger line points at one of its own person''s tasks' using errcode = '23514';
  end if;
  if new.project_id is not null and not exists (select 1 from public.projects p where p.id = new.project_id and p.user_id = new.user_id) then
    raise exception 'a ledger line points at one of its own person''s projects' using errcode = '23514';
  end if;
  if new.entry_id is not null and not exists (select 1 from public.entries e where e.id = new.entry_id and e.user_id = new.user_id) then
    raise exception 'a ledger line points at one of its own person''s recordings' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger own_pointers before insert or update of user_id, item_id, project_id, entry_id on public.events
  for each row execute function public.own_pointers_events();

create function public.own_pointers_entries() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.review_id is not null and not exists (select 1 from public.reviews r where r.id = new.review_id and r.user_id = new.user_id) then
    raise exception 'a recording points at one of its own person''s reviews' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger own_pointers before insert or update of user_id, review_id on public.entries
  for each row execute function public.own_pointers_entries();

revoke execute on function public.own_pointers_focus(), public.own_pointers_time_sessions(), public.own_pointers_items(),
  public.own_pointers_events(), public.own_pointers_entries() from public, anon, authenticated;

-- A recording's path is the person's to write, and the server downloads and deletes by it with the server key:
-- only ever inside their own folder ("<user id>/<file>").
alter table public.entries add constraint entries_audio_own
  check (audio_path is null or (split_part(audio_path, '/', 1) = user_id::text and position('..' in audio_path) = 0));

-- ---- Filing runs: read-only for their person ----------------------------------------------------------------------
-- The undo data in a run is written back to rows as it stands (lib/night/filing.ts undoFiling). Only the server writes
-- runs; a person editing their own run's undo data could have set any column the day an in-app undo exists.
drop policy owner_all on public.filing_runs;
create policy owner_read on public.filing_runs for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.filing_runs from authenticated;

-- ---- Reminders go to push services only ---------------------------------------------------------------------------
-- The server calls whatever address a subscription holds. The route and lib/push.ts check it too (isPushEndpoint);
-- this covers a row written straight into the table.
alter table public.push_subscriptions add constraint push_endpoint_is_a_push_service check (
  length(endpoint) <= 2000
  and endpoint ~ '^https://(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com|[a-z0-9.-]+\.push\.apple\.com)/');

-- ---- A repeat's unit ----------------------------------------------------------------------------------------------
-- Any interval unit was accepted, and anything but day and week is walked one step at a time: a repeat of one second
-- from the year 2000 is 850 million steps, and a few dozen such calls held every API connection until they timed out.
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
  if v_unit not in ('day', 'week', 'month', 'year') then
    raise exception 'a repeat is in days, weeks, months or years' using errcode = 'PT400';
  end if;
  if v_unit in ('day', 'week') then
    v_days := v_every * case v_unit when 'week' then 7 else 1 end;
    return p_from + v_days * greatest(1, ceil((p_today - p_from)::numeric / v_days)::int);
  end if;
  loop
    v_next := (p_from + ((v_n * v_every)::text || ' ' || v_unit)::interval)::date;
    exit when v_next >= p_today or v_n >= 20000;                -- months since year 1 are ~24,000: never an endless walk
    v_n := v_n + 1;
  end loop;
  return v_next;
end;
$$;

-- ---- The time zone is a zone name ---------------------------------------------------------------------------------
-- It is copied into every login token ("tz"). Settings checks it; a direct write did not.
alter table public.settings add constraint settings_timezone_is_a_zone
  check (length(timezone) <= 64 and timezone ~ '^[A-Za-z0-9_+/-]+$');

-- The voice profile's two lists go into prompts whole and had no limit (the largest today: 13 words).
alter table public.settings add constraint settings_voice_profile_size
  check (cardinality(vocabulary) <= 5000 and cardinality(corrections) <= 5000);

-- ---- A request for an invite is never overwritten -----------------------------------------------------------------
-- After an hour, a second request with the same email replaced the first one's name and answers: anyone who knew a
-- waiting person's email could do it. Now the first one stays.
create or replace function public.request_access(p_name text, p_email text, p_pain text, p_role text default null,
  p_tools text default null, p_source text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  n text := trim(p_name);
  e text := lower(trim(p_email));
  p text := trim(p_pain);
begin
  if n is null or length(n) not between 1 and 120 then raise exception 'invalid name' using errcode = '22023'; end if;
  if e is null or length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email' using errcode = '22023'; end if;
  if p is null or length(p) not between 1 and 1000 then raise exception 'invalid answer' using errcode = '22023'; end if;
  if exists (select 1 from public.access_requests r where r.email = e) then
    return true;
  end if;
  if (select count(*) from public.access_requests r where r.updated_at > now() - interval '1 hour') >= 1000 then
    raise exception 'too many requests' using errcode = '54000';
  end if;
  insert into public.access_requests (name, email, pain, role, tools, source)
  values (n, e, p, nullif(left(trim(p_role), 40), ''), nullif(left(trim(p_tools), 300), ''), nullif(left(trim(p_source), 200), ''))
  on conflict (email) do nothing;
  return true;
end $$;

-- ---- Small ones ---------------------------------------------------------------------------------------------------
-- user_today was the one function never taken from the public: signed-in callers and the server keep it.
revoke execute on function public.user_today(uuid) from public, anon;
grant execute on function public.user_today(uuid) to authenticated, service_role;

-- No account row at all used to read as "no end date". Nothing removes that row today; if something ever does, the
-- answer is "ended", not "open for ever". A row with no trial clock (the owner) stays open.
create or replace function public.access_for(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_trial timestamptz;
  e record;
begin
  select trial_ends_at into v_trial from public.accounts where user_id = p_user;
  if not found then
    return jsonb_build_object('until', 0, 'state', 'trial');
  end if;
  if v_trial is null then
    return jsonb_build_object('until', null, 'state', 'open');
  end if;
  select source, status, ends_at into e from public.entitlements
   where user_id = p_user order by ends_at desc limit 1;
  if e.ends_at is null or e.ends_at <= v_trial then
    return jsonb_build_object('until', extract(epoch from v_trial)::bigint, 'state', 'trial');
  end if;
  return jsonb_build_object('until', extract(epoch from e.ends_at)::bigint, 'state',
    case when e.source = 'comp' then 'comp' when e.status in ('on_hold', 'past_due') then 'hold' else 'paid' end);
end $$;

-- ---- What live already has by hand, written down so a rebuilt project gets it too ---------------------------------
-- The tick's address: the first schedule (20261013120000) posts the cron secret to the old sakshi-steel.vercel.app
-- name. Live was re-pointed by hand; a database built from these files would have sent the secret to whoever holds
-- that name. Same job name, so this replaces it.
select cron.schedule('saxi-tick', '*/15 * * * *', $cron$
  select net.http_post(
    url := 'https://app.saxi.me/api/cron/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
$cron$);

-- Recordings are audio: the bucket's file-type rule was set in the dashboard only.
update storage.buckets set allowed_mime_types = array['audio/*'] where id = 'audio';

-- ---- For the code that deploys next -------------------------------------------------------------------------------
-- /api/activity will save windows by (user_id, id), so a window id another person's row already has can never
-- overwrite that row. Part 2 makes this the primary key once that code is live.
create unique index activity_user_id_id on public.activity (user_id, id);

-- Linking a computer: requests waiting are counted per address (its scrambled form, as the daily caps keep it), so
-- one address can't fill the list for everyone.
alter table public.pc_links add column ip_hash text;
create index pc_links_waiting_ip on public.pc_links (ip_hash) where user_id is null;

-- Files left in the recordings bucket under a folder that is no longer anyone's account (an upload that was still on
-- its way while the account was deleted). The daily cleanup removes them. Server only.
create function public.orphan_audio(p_limit int default 500)
returns setof text language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'audio' and o.created_at < now() - interval '1 hour'
    and not exists (select 1 from auth.users u where u.id::text = split_part(o.name, '/', 1))
  limit p_limit;
$$;
revoke execute on function public.orphan_audio(int) from public, anon, authenticated;
grant execute on function public.orphan_audio(int) to service_role;
