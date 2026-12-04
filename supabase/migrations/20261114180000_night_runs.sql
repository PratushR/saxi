-- W2 (DEPLOY_PLAN §3.8): night runs for every user, and the librarian's merges on their own (his note of 9 Nov).
--
-- 1. night_runs: one row per user per night. The tick queues a row when a user's 03:00 has passed and they did
--    something since their last run; the night route claims rows (skip locked) and runs the steps on Gemini.
-- 2. note_merges: every merge the librarian makes, with what's needed to take that one merge back. Notes Home shows
--    the week's merges Wednesday to Friday with Keep / Undo; nothing waits on his answer.

create table public.night_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  night date not null,                       -- the Saxi day the run closes (the day before the 03:00 that queued it)
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'error')),
  tries smallint not null default 0,
  claimed_at timestamptz,
  finished_at timestamptz,
  steps jsonb not null default '{}',         -- step -> { ok, ms, model, prompt, counts } or { ok: false, error }
  error text,
  created_at timestamptz not null default now(),
  unique (user_id, night)
);
create index night_runs_waiting on public.night_runs (created_at) where status in ('queued', 'running');
alter table public.night_runs enable row level security;
create policy owner_read on public.night_runs for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.night_runs from authenticated, anon;

-- Takes up to p_limit rows to work on: queued ones, and running ones whose worker went quiet for 6 minutes (a function
-- that hit its time limit). Three tries at most; a row past that is closed as an error.
create or replace function public.claim_night_runs(p_limit int)
returns setof public.night_runs
language plpgsql
set search_path = ''
as $$
begin
  update public.night_runs set status = 'error', error = coalesce(error, 'stopped after 3 tries'), finished_at = now()
   where status = 'running' and tries >= 3 and claimed_at < now() - interval '6 minutes';
  return query
  update public.night_runs r set status = 'running', claimed_at = now(), tries = r.tries + 1
   where r.id in (select id from public.night_runs
                   where status = 'queued' or (status = 'running' and tries < 3 and claimed_at < now() - interval '6 minutes')
                   order by created_at limit p_limit for update skip locked)
  returning r.*;
end;
$$;
revoke all on function public.claim_night_runs(int) from public, anon, authenticated;
grant execute on function public.claim_night_runs(int) to service_role;

create table public.note_merges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  run_id uuid references public.librarian_runs on delete set null,
  into_id uuid not null references public.notes on delete cascade,
  from_id uuid not null references public.notes on delete cascade,
  into_title text not null,                  -- as shown when merged, for the card
  from_title text not null,
  added text not null,                       -- what the merge put at the end of the kept note
  merged_at timestamptz not null default now(),
  answer text check (answer in ('keep', 'undo')),
  answered_at timestamptz,
  outcome text
);
create index note_merges_user on public.note_merges (user_id, merged_at desc);
create index note_merges_run on public.note_merges (run_id) where run_id is not null;
create index note_merges_into on public.note_merges (into_id);
create index note_merges_from on public.note_merges (from_id);
alter table public.note_merges enable row level security;
create policy owner_read on public.note_merges for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.note_merges from authenticated, anon;

-- A merge is recorded from the tidy that made it: apply_librarian_plan keeps both notes as they were in the run's
-- `undo`, so the trigger needs no change to that function. Its text join is the same as the merge's own.
create or replace function public.record_note_merges()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op jsonb;
  v_into jsonb;
  v_from jsonb;
  v_shown text;
begin
  if tg_op = 'UPDATE' then
    -- The whole tidy undone (the app's "Tidied · Undo"): its merges are undone with it.
    if old.undone_at is null and new.undone_at is not null then
      update public.note_merges set answer = 'undo', answered_at = coalesce(answered_at, now()), outcome = 'the whole tidy was undone'
       where run_id = new.id and answer is distinct from 'undo';
    end if;
    return new;
  end if;
  for v_op in select value from jsonb_array_elements(coalesce(new.plan->'ops', '[]')) where value->>'op' = 'merge' loop
    v_into := new.undo->'notes'->(v_op->>'into');
    v_from := new.undo->'notes'->(v_op->>'from');
    if v_into is null or v_from is null then continue; end if;
    insert into public.note_merges (user_id, run_id, into_id, from_id, into_title, from_title, added)
    select new.user_id, new.id, (v_into->>'id')::uuid, (v_from->>'id')::uuid,
           coalesce(nullif(btrim(v_into->>'title'), ''), nullif(btrim(new.undo->'meta'->(v_into->>'id')->>'title'), ''),
                    left(btrim(split_part(btrim(v_into->>'body', E' \n'), E'\n', 1), ' #-*'), 60)),
           coalesce(nullif(btrim(v_from->>'title'), ''), nullif(btrim(new.undo->'meta'->(v_from->>'id')->>'title'), ''),
                    left(btrim(split_part(btrim(v_from->>'body', E' \n'), E'\n', 1), ' #-*'), 60)),
           concat_ws(E'\n', nullif(btrim(v_from->>'title'), ''), nullif(btrim(v_from->>'body', E' \n'), ''));
  end loop;
  return new;
end;
$$;
create trigger note_merges_from_runs after insert or update of undone_at on public.librarian_runs
  for each row execute function public.record_note_merges();
revoke all on function public.record_note_merges() from public, anon, authenticated;

-- Keep or Undo, one merge (the Wednesday card). Undo brings the copy back out of the Trash and takes what the merge
-- added off the kept note, exactly; if he has edited inside that part since, the kept note stays as he left it (both
-- notes then hold the words: nothing is lost). Answering twice returns the first answer.
create or replace function public.review_note_merge(p_merge uuid, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.note_merges;
  v_body text;
  v_at int;
begin
  select * into m from public.note_merges where id = p_merge and (auth.uid() is null or user_id = auth.uid()) for update;
  if not found then
    raise exception 'merge not found' using errcode = 'PT404';
  end if;
  if m.answer is not null then
    return jsonb_build_object('answer', m.answer, 'outcome', m.outcome);
  end if;
  if p_answer = 'keep' then
    update public.note_merges set answer = 'keep', answered_at = now() where id = m.id;
    return jsonb_build_object('answer', 'keep', 'outcome', null);
  end if;
  if p_answer is distinct from 'undo' then
    raise exception 'answer keep or undo' using errcode = 'PT400';
  end if;
  perform set_config('sakshi.keep_version', 'on', true);       -- both notes keep their merged text in History

  update public.notes set trashed_at = null, updated_at = greatest(now(), updated_at + interval '1 millisecond')
   where id = m.from_id and user_id = m.user_id;
  select body into v_body from public.notes where id = m.into_id and user_id = m.user_id for update;
  v_at := case when m.added = '' then 0 else strpos(v_body, m.added) end;
  if v_at > 0 then
    update public.notes
       set body = rtrim(left(v_body, v_at - 1), E' \n') || substr(v_body, v_at + length(m.added)),
           updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where id = m.into_id;
  end if;
  update public.note_merges
     set answer = 'undo', answered_at = now(),
         outcome = case when v_at > 0 then 'both notes back' else 'the copy is back; the kept note stays as you edited it' end
   where id = m.id
  returning outcome into m.outcome;
  return jsonb_build_object('answer', 'undo', 'outcome', m.outcome);
end;
$$;
revoke all on function public.review_note_merge(uuid, text) from public, anon;
grant execute on function public.review_note_merge(uuid, text) to authenticated, service_role;
