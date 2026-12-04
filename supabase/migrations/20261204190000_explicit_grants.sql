-- Access the earlier files took as given. Saxi's hosted project hands the three API roles every permission on a new
-- table in public, and the files before this one only took away what wasn't wanted. A database that hands out
-- nothing (a local `supabase start`, CLI 2.106) was left with a server role that could read no table and signed-in
-- people who couldn't read their own account, consents or plan: every database test failed on "permission denied".
-- The list below is the difference between the two, read on 2026-12-04. Where the permissions are already there,
-- as on Saxi's own project, every line changes nothing.

-- The server's role (the service key): everything in public, and whatever later files add there.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select, update on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- Signed-in people read their own rows of these; the row rules pick the rows. Signed-out visitors get nothing
-- (20261127130000_w5_after_deploy.sql).
grant select on public.accounts, public.consents, public.credits, public.entitlements, public.librarian_asks,
  public.night_runs, public.note_merges, public.profiles, public.user_roles to authenticated;
