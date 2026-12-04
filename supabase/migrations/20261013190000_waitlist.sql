-- The marketing site's waitlist (website/): people waiting for Saxi to open, each with a referral code.
-- Only join_waitlist() touches the table (security definer, callable with the public anon key from the site's
-- server function); RLS is on with no policies, so nobody can read or list the emails through the API.

create table public.waitlist (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  ref_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  referred_by text,
  source text check (length(source) <= 64),
  created_at timestamptz not null default now()
);
alter table public.waitlist enable row level security;
create index waitlist_referred_by on public.waitlist (referred_by);

-- Joins (or finds) an email and returns its referral code, its place in line and how many are waiting.
-- Place: more referrals first, then earlier sign-up. Joining again with the same email changes nothing.
-- ponytail: place is computed by scanning the table, fine for thousands of rows; keep a counter column past that.
create or replace function public.join_waitlist(p_email text, p_ref text default null, p_source text default null)
returns table (code text, place bigint, total bigint)
language plpgsql security definer set search_path = public as $$
declare
  e text := lower(trim(p_email));
  r text := nullif(lower(trim(p_ref)), '');
  my_code text;
begin
  if e is null or length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  if r is not null and not exists (select 1 from public.waitlist w where w.ref_code = r) then
    r := null;                                                -- an unknown code counts for nobody
  end if;
  insert into public.waitlist (email, referred_by, source)
  values (e, r, left(p_source, 64))
  on conflict (email) do nothing;
  select w.ref_code into my_code from public.waitlist w where w.email = e;

  return query
  with counts as (
    select w.ref_code as c, w.created_at as at, (select count(*) from public.waitlist x where x.referred_by = w.ref_code) as n
    from public.waitlist w
  ), mine as (select k.n, k.at from counts k where k.c = my_code)
  select my_code,
         1 + (select count(*) from counts k, mine m where k.n > m.n or (k.n = m.n and k.at < m.at)),
         (select count(*) from public.waitlist);
end $$;

revoke all on function public.join_waitlist(text, text, text) from public;
grant execute on function public.join_waitlist(text, text, text) to anon, authenticated, service_role;
