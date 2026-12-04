-- A copy of Saxi that someone runs for themselves (W6, the public repo): nothing in its database may point at Saxi's
-- own addresses. Two things did.
--
-- 1. The tick. Its schedule (20261127120000) posted the copy's own cron secret to https://app.saxi.me/api/cron/tick.
--    The address now comes from Vault: `app_url`, set next to `cron_secret` (tools/self-host.ts does both). With no
--    app_url there is no call at all.
-- 2. The uptime check (20261118120000) watches app.saxi.me and www.saxi.me. Those two rows stay only where app_url
--    says this is Saxi's own database. Anywhere else they go, and the check has nothing to do until rows are added.
--
-- Live: `app_url` was put in Vault before this file ran, so the tick never missed a turn.

-- Same job name, so this replaces the schedule.
select cron.schedule('saxi-tick', '*/15 * * * *', $cron$
  select net.http_post(
    url := rtrim(s.decrypted_secret, '/') || '/api/cron/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000)
  from vault.decrypted_secrets s
  where s.name = 'app_url';
$cron$);

delete from public.uptime_watch
where url in ('https://app.saxi.me/', 'https://www.saxi.me/')
  and not exists (
    select 1 from vault.decrypted_secrets
    where name = 'app_url' and rtrim(decrypted_secret, '/') = 'https://app.saxi.me');
