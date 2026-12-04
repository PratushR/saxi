-- Unify step 4 (docs/UNIFIED_PLAN.md): Keep-style notes, written by the phone even when offline.
-- The phone sets the id, so a note made in airplane mode keeps it, and writes whole notes through
-- save_notes(): last write wins per note, by the editing device's clock.

create table public.notes (
  id uuid primary key,                               -- set by the phone
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  title text not null default '',
  body text not null default '',                     -- empty when items is set
  items jsonb,                                       -- [{text, done}] = checklist; null = plain note
  color text not null default 'default' check (color in
    ('default', 'coral', 'peach', 'sand', 'mint', 'sage', 'fog', 'storm', 'dusk', 'blossom', 'clay', 'chalk')),
  pinned boolean not null default false,
  archived boolean not null default false,
  trashed_at timestamptz,                            -- in Trash since then; emptied after 7 days
  labels text[] not null default '{}',
  voice boolean not null default false,              -- made with the mic
  voice_text text,                                   -- transcript as delivered; the first edit is learned from, then cleared
  status text check (status in ('transcribing', 'queued', 'failed')),   -- null = nothing pending
  error text,
  models jsonb,                                      -- provider, model id, prompt version of transcription, cleanup, learning
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()      -- the editing device's clock; decides which write wins
);

create index notes_user_updated on public.notes (user_id, updated_at desc);

alter table public.notes enable row level security;
create policy owner_all on public.notes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.notes from anon;
grant select, insert, update, delete on public.notes to authenticated;

-- Live sync: other devices hear about changes (RLS decides who hears what).
alter publication supabase_realtime add table public.notes;

-- The voice profile: settings.vocabulary (spellings, already fed to every transcription) plus
-- "heard => meant" pairs that only the notes cleanup pass applies.
alter table public.settings add column corrections text[] not null default '{}';

-- Upserts whole notes from the phone's outbox. A write older than the stored one is skipped, so an
-- offline phone's stale copy can't overwrite a newer edit from the laptop.
create or replace function public.save_notes(p_notes jsonb)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.notes as n
    (id, title, body, items, color, pinned, archived, trashed_at, labels, voice, voice_text, status, error, models,
     created_at, updated_at)
  select r.id, coalesce(r.title, ''), coalesce(r.body, ''), r.items, coalesce(r.color, 'default'),
    coalesce(r.pinned, false), coalesce(r.archived, false), r.trashed_at, coalesce(r.labels, '{}'),
    coalesce(r.voice, false), r.voice_text, r.status, r.error, r.models,
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(null::public.notes, p_notes) r
  on conflict (id) do update set
    title = excluded.title, body = excluded.body, items = excluded.items, color = excluded.color,
    pinned = excluded.pinned, archived = excluded.archived, trashed_at = excluded.trashed_at,
    labels = excluded.labels, voice = excluded.voice, voice_text = excluded.voice_text, status = excluded.status,
    error = excluded.error, models = excluded.models, updated_at = excluded.updated_at
  where n.updated_at <= excluded.updated_at;
$$;

revoke all on function public.save_notes(jsonb) from public, anon;
grant execute on function public.save_notes(jsonb) to authenticated;
