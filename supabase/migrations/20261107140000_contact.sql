-- The marketing site's contact form (website/contact.html → api/contact.js).
-- Same shape as the waitlist: only submit_contact() writes (security definer, callable with the public anon key from the
-- site's server function); RLS is on with no policies, so nobody can read the messages through the API.
-- Pratush reads them in the Supabase dashboard (Table editor → contact_messages).

create table public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  email text not null check (length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  message text not null check (length(message) between 1 and 5000),
  source text check (length(source) <= 64),
  created_at timestamptz not null default now()
);
alter table public.contact_messages enable row level security;
create index contact_messages_created_at on public.contact_messages (created_at desc);

-- Saves one message. Light flood guard: at most 5 messages per email address per hour.
create or replace function public.submit_contact(p_name text, p_email text, p_message text, p_source text default null)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  n text := trim(p_name);
  e text := lower(trim(p_email));
  m text := trim(p_message);
begin
  if n is null or length(n) not between 1 and 120 then raise exception 'invalid name' using errcode = '22023'; end if;
  if e is null or length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email' using errcode = '22023'; end if;
  if m is null or length(m) not between 1 and 5000 then raise exception 'invalid message' using errcode = '22023'; end if;
  if (select count(*) from public.contact_messages c where c.email = e and c.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too many messages' using errcode = '54000';
  end if;
  insert into public.contact_messages (name, email, message, source) values (n, e, m, left(p_source, 64));
  return true;
end $$;

revoke all on function public.submit_contact(text, text, text, text) from public;
grant execute on function public.submit_contact(text, text, text, text) to anon, authenticated, service_role;
