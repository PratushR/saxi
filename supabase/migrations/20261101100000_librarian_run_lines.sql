-- The last tidy for the phone's "Last tidy" sheet, without its heavy parts (audit, 2026-11-01). A plan carries every
-- topic summary and formatted note (40+ KB) and the Notes screen loaded it on every open; the sheet needs only names.
-- A summary becomes "" (the sheet only asks whether there was one); format bodies and sources go. Small enough to keep
-- on the phone again, so the sheet reads the same offline. security_invoker: librarian_runs' own row security applies.

create or replace view public.librarian_run_lines with (security_invoker = true) as
select r.id, r.user_id, r.ran_at, r.undone_at, r.report,
  jsonb_build_object('ops', coalesce((
    select jsonb_agg(case when o ? 'summary' then (o - 'summary' - 'sources') || '{"summary": ""}'::jsonb
                          else o - 'body' - 'sources' end order by e.i)
      from jsonb_array_elements(r.plan->'ops') with ordinality as e(o, i)), '[]'::jsonb)) as plan
from public.librarian_runs r;

revoke all on public.librarian_run_lines from anon;
grant select on public.librarian_run_lines to authenticated;
