-- "My order" after a drag: the client sends the siblings' ids in their new order; positions become 1, 2, 3...
create function public.reorder_tasks(p_ids uuid[])
returns int
language sql
security invoker
set search_path = ''
as $$
  with o as (select id, ord from unnest(p_ids) with ordinality as t(id, ord))
  update public.items i set position = o.ord, updated_at = now() from o where i.id = o.id
  returning 1;
$$;

revoke execute on function public.reorder_tasks(uuid[]) from public, anon;
grant execute on function public.reorder_tasks(uuid[]) to authenticated, service_role;
