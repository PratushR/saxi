-- Invite-only early access (his note of 14 Nov; DEPLOY_PLAN step 4b). Sign-up stays closed: saxi.me/request asks three
-- questions, Pratush reads the answers and lets people in one by one (tools/invite.ts).
-- Same shape as the contact form: only request_access() writes (security definer, called with the public anon key from
-- the site's server function); RLS on with no policies, so nobody reads the answers through the API.

create table public.access_requests (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  email text not null unique check (length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  pain text not null check (length(pain) between 1 and 1000),      -- what they keep dropping or losing track of
  role text check (length(role) <= 40),                             -- founder, freelancer, creator, employee, student, other
  tools text check (length(tools) <= 300),                          -- what they use now to keep track
  source text check (length(source) <= 200),                        -- where they came from: ?ref= or the linking site
  status text not null default 'new' check (status in ('new', 'invited', 'declined')),
  invited_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.access_requests enable row level security;
create index access_requests_created_at on public.access_requests (created_at desc);

-- Saves one request; asking again with the same email updates the answers. Flood guard: 100 requests an hour in all.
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
  if (select count(*) from public.access_requests r where r.updated_at > now() - interval '1 hour') >= 100 then
    raise exception 'too many requests' using errcode = '54000';
  end if;
  insert into public.access_requests (name, email, pain, role, tools, source)
  values (n, e, p, nullif(left(trim(p_role), 40), ''), nullif(left(trim(p_tools), 300), ''), nullif(left(trim(p_source), 200), ''))
  on conflict (email) do update
    set name = excluded.name, pain = excluded.pain, role = excluded.role, tools = excluded.tools, updated_at = now();
  return true;
end $$;

revoke all on function public.request_access(text, text, text, text, text, text) from public;
grant execute on function public.request_access(text, text, text, text, text, text) to anon, authenticated, service_role;

-- When the "3 days left" email went out, so the tick sends it once per trial.
alter table public.accounts add column trial_notice_at timestamptz;
