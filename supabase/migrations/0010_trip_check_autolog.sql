-- ===========================================================================
-- Geotab trip check, phase 2: auto-logging and the 30-minute schedule.
-- Run after 0009. Additive and idempotent: safe to run more than once.
--
--  * op_allocations.source   ''               = logged by a person
--                            'auto'           = logged by the trip-check job
--                                               (planned, Geotab saw it run,
--                                               nobody logged it within 3 h;
--                                               passengers = bus capacity)
--                            'auto_corrected' = an auto-logged run a person
--                                               has since corrected
--  * op_allocations.plan_trip_id  (from 0006; re-declared in case it was never
--    applied) — the job links auto-logged runs to their plan through this
--    column, never through the shared app_config link list, so it can't race
--    a person saving that list.
--  * pg_cron calls the trip-check Edge Function every 30 minutes. It uses the
--    same Vault secret 'cron_secret' as daily-reminders (0008). Until the
--    function is deployed and its Geotab secrets are set, the calls simply
--    fail and change nothing.
--
-- Setup (once):
--   supabase functions deploy trip-check
--   supabase secrets set GEOTAB_USER=... GEOTAB_PASSWORD=... GEOTAB_DATABASE=Kalumbila
--   (CRON_SECRET is already set for daily-reminders and is shared.)
-- ===========================================================================

alter table public.op_allocations add column if not exists plan_trip_id text;
alter table public.op_allocations add column if not exists source text default '';

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  perform cron.unschedule('trip-check');
exception when others then
  -- not scheduled yet
end $$;

select cron.schedule(
  'trip-check',
  '*/30 * * * *',
  $$
  select net.http_post(
    url := 'https://uwzofykghqebqhvroxxh.supabase.co/functions/v1/trip-check',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- To stop the job:   select cron.unschedule('trip-check');
-- To see its calls:  select * from net._http_response order by created desc limit 20;
