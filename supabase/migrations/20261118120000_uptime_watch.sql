-- Uptime alert (2026-11-18). Vercel paused every project from 17 Nov ~19:45 to 18 Nov 16:33 IST and nobody knew
-- for 21 hours. Supabase checks app.saxi.me and www.saxi.me every 5 minutes and emails Pratush through Resend when a
-- site fails twice in a row (5-10 minutes), and again when it is back. Runs here, not on Vercel, so it still works
-- when Vercel is the thing that's down.
-- Secrets live in Vault, set outside this file: resend_api_key, uptime_alert_to.
-- ponytail: one recipient, email only; add a phone push when email proves too slow.

create table if not exists public.uptime_watch (
  url text primary key,
  last_request bigint,          -- net.http_get id from the previous tick
  fails int not null default 0, -- failed checks in a row
  down_since timestamptz,       -- set once the alert has gone out
  checked_at timestamptz
);
alter table public.uptime_watch enable row level security; -- no policies: only the cron job touches it

insert into public.uptime_watch (url) values ('https://app.saxi.me/'), ('https://www.saxi.me/')
on conflict do nothing;

create or replace function public.uptime_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare
  w record;
  res record;
  ok boolean;
  key text := (select decrypted_secret from vault.decrypted_secrets where name = 'resend_api_key');
  to_addr text := (select decrypted_secret from vault.decrypted_secrets where name = 'uptime_alert_to');
  subj text;
  body text;
begin
  for w in select * from public.uptime_watch for update loop
    subj := null;
    select status_code, timed_out, error_msg into res from net._http_response where id = w.last_request;
    if found then
      ok := coalesce(res.status_code between 200 and 399, false);
      if ok then
        if w.down_since is not null then
          subj := 'Saxi is back up: ' || w.url;
          body := w.url || ' answers again. It was down for about '
            || round(extract(epoch from now() - w.down_since) / 60) || ' minutes.';
        end if;
        update public.uptime_watch set fails = 0, down_since = null where url = w.url;
      else
        update public.uptime_watch set fails = fails + 1 where url = w.url;
        if w.fails + 1 = 2 then
          subj := 'Saxi is DOWN: ' || w.url;
          body := w.url || ' failed two checks in a row (answer: '
            || coalesce(res.status_code::text, case when res.timed_out then 'timed out' else res.error_msg end, 'none')
            || '). 402 means Vercel paused the account: check vercel.com -> Settings -> Billing.';
          update public.uptime_watch set down_since = now() where url = w.url;
        end if;
      end if;
    end if;

    if subj is not null and key is not null and to_addr is not null then
      perform net.http_post(
        url := 'https://api.resend.com/emails',
        headers := jsonb_build_object('Authorization', 'Bearer ' || key, 'Content-Type', 'application/json'),
        body := jsonb_build_object('from', 'Saxi <hello@mail.saxi.me>', 'to', to_addr, 'subject', subj, 'text', body)
      );
    end if;

    update public.uptime_watch
      set last_request = net.http_get(url := w.url, timeout_milliseconds := 15000), checked_at = now()
      where url = w.url;
  end loop;
end $$;

revoke all on function public.uptime_tick() from public, anon, authenticated;

select cron.unschedule('saxi-uptime') where exists (select 1 from cron.job where jobname = 'saxi-uptime');
select cron.schedule('saxi-uptime', '*/5 * * * *', $$select public.uptime_tick()$$);
