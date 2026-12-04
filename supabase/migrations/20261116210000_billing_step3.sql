-- W1 step 3 (docs/DEPLOY_PLAN.md §3.4a, 2026-11-16): read & export mode.
-- The people whose trial or plan has ended, by the same rule as access_for (one source of truth). The tick asks once
-- per run and skips their AI jobs. Server only.
create function public.users_without_access()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select a.user_id
    from public.accounts a, lateral (select public.access_for(a.user_id) as x) f
   where f.x->>'state' <> 'open' and (f.x->>'until')::bigint <= extract(epoch from now())
$$;
revoke execute on function public.users_without_access() from public, anon, authenticated;
grant execute on function public.users_without_access() to service_role;
