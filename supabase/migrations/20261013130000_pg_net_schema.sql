-- pg_net went into public with 20261013120000 (Supabase's advisor: "Extension in Public"). It isn't relocatable, so
-- it is dropped and made again in the extensions schema; its functions stay in schema net, which the saxi-tick job
-- calls by name, so the schedule keeps working. Only requests still queued at this moment would be lost.
drop extension if exists pg_net;
create extension if not exists pg_net with schema extensions;
