-- The Wednesday card names each merge as the notes are called after the tidy (a title given in the same tidy counts),
-- not as they were before it. Same function as 20261114180000_night_runs.sql otherwise.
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
           coalesce(nullif(btrim(v_into->>'title'), ''),
                    (select nullif(btrim(m.title), '') from public.note_meta m where m.note_id = (v_into->>'id')::uuid),
                    left(btrim(split_part(btrim(v_into->>'body', E' \n'), E'\n', 1), ' #-*'), 60)),
           coalesce(nullif(btrim(v_from->>'title'), ''),
                    (select nullif(btrim(m.title), '') from public.note_meta m where m.note_id = (v_from->>'id')::uuid),
                    left(btrim(split_part(btrim(v_from->>'body', E' \n'), E'\n', 1), ' #-*'), 60)),
           concat_ws(E'\n', nullif(btrim(v_from->>'title'), ''), nullif(btrim(v_from->>'body', E' \n'), ''));
  end loop;
  return new;
end;
$$;
revoke all on function public.record_note_merges() from public, anon, authenticated;
