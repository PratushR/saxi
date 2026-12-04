-- The site's two forms (request an invite, contact) post to the app now (app/api/site/route.ts), which checks
-- Cloudflare's bot check and calls these functions with the server key. Before, anyone holding the public key could
-- call them in a loop: 100 junk requests shut the request form for everyone for an hour, asking again with someone's
-- email overwrote their answers, and a new email per message got past the contact form's limit.

-- Saves one request. An email that asked within the hour, or was already invited or declined, keeps the answers on
-- file (true is still returned: they are on the list). Ceiling: 1,000 requests an hour in all.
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
  if exists (select 1 from public.access_requests r where r.email = e and (r.status <> 'new' or r.updated_at > now() - interval '1 hour')) then
    return true;
  end if;
  if (select count(*) from public.access_requests r where r.updated_at > now() - interval '1 hour') >= 1000 then
    raise exception 'too many requests' using errcode = '54000';
  end if;
  insert into public.access_requests (name, email, pain, role, tools, source)
  values (n, e, p, nullif(left(trim(p_role), 40), ''), nullif(left(trim(p_tools), 300), ''), nullif(left(trim(p_source), 200), ''))
  on conflict (email) do update
    set name = excluded.name, pain = excluded.pain, role = excluded.role, tools = excluded.tools, updated_at = now();
  return true;
end $$;

-- Saves one message. At most 5 an hour per email address, and 200 an hour in all.
create or replace function public.submit_contact(p_name text, p_email text, p_message text, p_source text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  n text := trim(p_name);
  e text := lower(trim(p_email));
  m text := trim(p_message);
begin
  if n is null or length(n) not between 1 and 120 then raise exception 'invalid name' using errcode = '22023'; end if;
  if e is null or length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email' using errcode = '22023'; end if;
  if m is null or length(m) not between 1 and 5000 then raise exception 'invalid message' using errcode = '22023'; end if;
  if (select count(*) from public.contact_messages c where c.email = e and c.created_at > now() - interval '1 hour') >= 5
     or (select count(*) from public.contact_messages c where c.created_at > now() - interval '1 hour') >= 200 then
    raise exception 'too many messages' using errcode = '54000';
  end if;
  insert into public.contact_messages (name, email, message, source) values (n, e, m, left(p_source, 64));
  return true;
end $$;

revoke execute on function public.request_access(text, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.submit_contact(text, text, text, text) from public, anon, authenticated;
