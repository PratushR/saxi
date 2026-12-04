-- BUILD_PLAN Phases 2-4, the parts still missing (docs/FINISH_PLAN.md): the 15-minute tick and its log, the
-- calendar feed, Trello receipts, push nudges, the weekly review, and "moved 3 times" in Needs a decision.
-- The Vault secret 'cron_secret' (= CRON_SECRET) is created separately, never in a file in git.

-- ---- The tick: pg_cron calls /api/cron/tick every 15 minutes with the secret from Vault ------------------------
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;   -- not public (Supabase's advisor; see 20261013130000)

-- Each job of each tick: the System panel shows the last run and the last error; feeds read their health from
-- integrations instead.
create table public.job_runs (
  id bigserial primary key,
  user_id uuid not null references auth.users on delete cascade,
  job text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  stats jsonb not null default '{}',
  error text
);
create index job_runs_user_job_started on public.job_runs (user_id, job, started_at desc);
alter table public.job_runs enable row level security;
create policy owner_read on public.job_runs for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.job_runs from anon;
grant select on public.job_runs to authenticated;

-- ---- Feeds ------------------------------------------------------------------------------------------------------
-- The calendar's secret iCal address and Trello's key and token, sealed with TOKEN_ENCRYPTION_KEY (lib/crypto.ts).
-- Service role only: the browser gets each feed's health through /api/settings, never the secret, not even sealed.
create table public.integrations (
  user_id uuid not null references auth.users on delete cascade,
  provider text not null check (provider in ('calendar', 'trello')),
  secret_ciphertext text not null,
  meta jsonb not null default '{}',              -- calendar: its name and event count; trello: member, boards, cursors
  fails int not null default 0,                  -- syncs in a row that didn't go through; 3 raise the banner
  error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);
alter table public.integrations enable row level security;      -- no policies: service role only
revoke all on public.integrations from anon, authenticated;

-- What the calendar holds from yesterday to 30 days ahead, refreshed every tick. Each occurrence of a repeating
-- event is its own row: id = the event's UID, plus the occurrence's original start for a repeat.
create table public.calendar_events (
  user_id uuid not null references auth.users on delete cascade,
  id text not null,
  title text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,        -- all-day events start at their day's 04:00 (lib/time.ts dayStart)
  location text,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index calendar_events_user_starts on public.calendar_events (user_id, starts_at);
alter table public.calendar_events enable row level security;
create policy owner_read on public.calendar_events for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.calendar_events from anon;
grant select on public.calendar_events to authenticated;

-- ---- Push nudges ------------------------------------------------------------------------------------------------
-- One row per phone (or laptop browser) that turned reminders on.
create table public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  keys jsonb not null,                            -- {p256dh, auth} from PushSubscription.toJSON()
  device text,                                    -- "Android · Chrome", shown in Settings
  created_at timestamptz not null default now(),
  last_sent_at timestamptz
);
alter table public.push_subscriptions enable row level security;
create policy owner_all on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.push_subscriptions from anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- One row per nudge per local day, written before it goes out: the claim that stops two ticks sending it twice.
-- 'evening' is the debrief nudge, or the re-entry one after 2 silent days.
create table public.nudges_log (
  id bigserial primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('morning', 'evening', 'review')),
  day date not null,
  title text not null default '',
  body text not null default '',
  url text,
  sent int not null default 0,                    -- devices it reached
  sent_at timestamptz not null default now(),
  unique (user_id, kind, day)
);
alter table public.nudges_log enable row level security;
create policy owner_read on public.nudges_log for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.nudges_log from anon;
grant select on public.nudges_log to authenticated;

-- ---- The weekly review ------------------------------------------------------------------------------------------
-- Built in code by the tick on Sunday evening (lib/review/); /review in Claude Code may add a written take
-- (content.narrative). Read-only for the phone; "Make these Monday's 3" writes focus, not this.
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  period text not null check (period in ('week', 'month')),
  period_start date not null,
  period_end date not null,
  content jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, period, period_start)
);
alter table public.reviews enable row level security;
create policy owner_read on public.reviews for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.reviews from anon;
grant select on public.reviews to authenticated;

-- ---- Needs a decision: "moved 3 times" --------------------------------------------------------------------------
-- A task asks for a decision once it has moved 3 more times than when it was last decided on (lib/tasks.ts), so a
-- task moved from the decision card doesn't come straight back. update_task sets it when called with decided.
alter table public.items add column decided_pushes int not null default 0;

-- update_task from 20261010230000_tasks.sql, plus one line: {"decided": true} marks the task as decided on, after
-- any date change in the same call (so the push it makes counts as decided).
create or replace function public.update_task(p_item uuid, p jsonb)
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
$$;

-- ---- The schedule -----------------------------------------------------------------------------------------------
-- Every 15 minutes (pg_cron runs in UTC; IST is UTC+5:30, so ticks still land on IST quarter hours, 21:30 included).
-- The route answers at once and does its work in after(), so pg_net's timeout never cuts a job short.
select cron.schedule('saxi-tick', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://sakshi-steel.vercel.app/api/cron/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
$$);

-- pg_cron never trims its own run history.
select cron.schedule('saxi-cron-history', '30 21 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$$);
