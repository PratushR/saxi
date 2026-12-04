-- Version history for notes (Pratush, 2026-10-11). Notes save on every keystroke, so a version is the note
-- as it stood before an editing session: when an edit comes 10+ minutes after the previous one, the old
-- text is kept. Only text counts (title, body, checklist); pins, colours and labels don't make versions.
-- ponytail: one long session without a 10-minute pause keeps no in-between versions, and versions are never
-- pruned; add a per-session cap or a 50-per-note limit if either ever matters.

create table public.note_versions (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.notes on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  title text not null,
  body text not null,
  items jsonb,
  saved_at timestamptz not null,                     -- when the note last looked like this (its updated_at then)
  unique (note_id, saved_at)
);

alter table public.note_versions enable row level security;
create policy owner_read on public.note_versions for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.note_versions from anon, authenticated;
grant select on public.note_versions to authenticated;   -- written only by the functions below

create or replace function public.keep_note_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.title, old.body, old.items) is distinct from (new.title, new.body, new.items)
     and new.updated_at - old.updated_at >= interval '10 minutes' then
    insert into public.note_versions (note_id, user_id, title, body, items, saved_at)
    values (old.id, old.user_id, old.title, old.body, old.items, old.updated_at)
    on conflict (note_id, saved_at) do nothing;
  end if;
  return new;
end;
$$;

create trigger notes_keep_version before update on public.notes
  for each row execute function public.keep_note_version();

-- Puts a version's text back. The current text is kept as a version first, so a restore can be undone.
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
  insert into public.note_versions (note_id, user_id, title, body, items, saved_at)
  select id, user_id, title, body, items, updated_at from public.notes where id = v.note_id and user_id = auth.uid()
  on conflict (note_id, saved_at) do nothing;
  update public.notes set title = v.title, body = v.body, items = v.items, updated_at = now()
  where id = v.note_id and user_id = auth.uid()
  returning * into n;
  return n;
end;
$$;

revoke all on function public.keep_note_version() from public, anon, authenticated;
revoke all on function public.restore_note_version(uuid) from public, anon;
grant execute on function public.restore_note_version(uuid) to authenticated;
