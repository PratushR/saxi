-- L3 · the "Before we start" screen (docs/DEPLOY_PLAN.md §3.3, 2026-11-11).
-- Every yes or no a person gives, with the version of the Terms and Privacy Policy they saw. Append-only: a change of
-- mind is a new row, so the record shows what was agreed and when. Read your own; only the server writes
-- (app/api/consent), so a row can't be made from the browser console.
create table public.consents (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('terms', 'ai', 'marketing')),   -- terms = 18+ and Terms + Privacy
  granted boolean not null,
  version text not null check (length(version) <= 20),
  created_at timestamptz not null default now()
);
create index consents_user_kind on public.consents (user_id, kind, created_at desc);
alter table public.consents enable row level security;
create policy owner_read on public.consents for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.consents from authenticated, anon;

-- The login token also carries the Terms version the person last agreed to (claim "consent"), so every page knows
-- whether to show the screen without a query. Still never blocks a sign-in.
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_user uuid := (event->>'user_id')::uuid;
  v_tz text;
  v_consent text;
begin
  select timezone into v_tz from public.settings where user_id = v_user;
  select version into v_consent from public.consents
   where user_id = v_user and kind = 'terms' and granted order by created_at desc limit 1;
  if v_tz is not null then event := jsonb_set(event, '{claims,tz}', to_jsonb(v_tz)); end if;
  if v_consent is not null then event := jsonb_set(event, '{claims,consent}', to_jsonb(v_consent)); end if;
  return event;
exception when others then
  return event;
end $$;
grant select (user_id, kind, granted, version, created_at) on public.consents to supabase_auth_admin;
create policy auth_admin_read on public.consents for select to supabase_auth_admin using (true);
