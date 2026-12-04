-- Lifetime tracked seconds per project (project_id null = no project). Orders the Time mode's project
-- colours (most-used projects get the 7 hues, stable across views) and answers "where did my hours go"
-- in Claude Code analytics. security_invoker: time_sessions' RLS applies, so each user sees only their own.
create view public.project_time_totals with (security_invoker = true) as
  select user_id, project_id, sum(extract(epoch from ended_at - started_at))::bigint as seconds
  from public.time_sessions
  where ended_at is not null
  group by user_id, project_id;

revoke all on public.project_time_totals from anon;
grant select on public.project_time_totals to authenticated;
