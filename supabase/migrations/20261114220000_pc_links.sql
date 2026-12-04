-- Watcher installers (2026-11-14): anyone links a computer from the browser, where tools/link-pc.ts only works for the
-- owner on his own PC. The watcher makes its own token and sends only its SHA-256 here with the computer's name; it
-- gets a short code back and opens app.saxi.me/link?code=…; the signed-in person says yes there, which sets user_id.
-- Until then the row is a request, removed after 15 minutes (app/api/pc/link). One row per computer.
-- settings.pc_token_hash stays: the owner's F9 dictation and his watcher share that one.
-- Server only: RLS on with no policies, so nothing reaches it through the browser's key.
create table public.pc_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users on delete cascade,            -- null until the person says yes
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{8}$'), -- what the person sees; no I, O, 0, 1
  device text not null check (length(device) between 1 and 80),
  os text not null check (os in ('windows', 'mac', 'linux')),
  created_at timestamptz not null default now(),
  linked_at timestamptz
);
create index pc_links_user on public.pc_links (user_id);
alter table public.pc_links enable row level security;
revoke all on public.pc_links from anon, authenticated;

-- Linking a computer is its own yes (DEPLOY_PLAN §3.3: "the PC watcher asks for its own consent"), kept like the others.
alter table public.consents drop constraint consents_kind_check;
alter table public.consents add constraint consents_kind_check check (kind in ('terms', 'ai', 'marketing', 'watcher'));
