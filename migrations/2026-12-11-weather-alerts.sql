-- Severe weather alerts pushed to the iPhone (WEATHER.md "Alerts on your phone", the owner 2026-12-11).
--
-- live_weather_alerts: one row per person — how much they want pushed and the places to
--   watch (their current place, rounded to ~1 km, and their saved Weather places; at most 5).
--   Written by the person's own app; read by the weather-alerts Edge Function.
-- live_weather_alerts_sent: which National Weather Service alerts each person has already
--   been told about (so an alert is pushed once, and its updates aren't pushed again).
--   Server only: no policies, so only the service role reaches it. Pruned after 14 days.
-- pg_cron calls weather-alerts every 10 minutes, only while someone has alerts on.
--
-- Additive only: no DROP.

create table if not exists public.live_weather_alerts (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  level      text not null default 'warnings',
  places     jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'live_weather_alerts_level_check') then
    alter table public.live_weather_alerts add constraint live_weather_alerts_level_check
      check (level in ('off', 'warnings', 'all'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'live_weather_alerts_places_check') then
    alter table public.live_weather_alerts add constraint live_weather_alerts_places_check
      check (jsonb_typeof(places) = 'array' and jsonb_array_length(places) <= 5 and pg_column_size(places) < 4000);
  end if;
end $$;

alter table public.live_weather_alerts enable row level security;
create policy weather_alerts_own_select on public.live_weather_alerts for select to authenticated using (user_id = (select auth.uid()));
create policy weather_alerts_own_insert on public.live_weather_alerts for insert to authenticated with check (user_id = (select auth.uid()));
create policy weather_alerts_own_update on public.live_weather_alerts for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy weather_alerts_own_delete on public.live_weather_alerts for delete to authenticated using (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.live_weather_alerts as restrictive for all to authenticated
  using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));

create table if not exists public.live_weather_alerts_sent (
  user_id  uuid not null references auth.users (id) on delete cascade,
  alert_id text not null,
  event    text,  -- so an Update that upgrades a Watch to a Warning still pushes
  sent_at  timestamptz not null default now(),
  primary key (user_id, alert_id)
);
alter table public.live_weather_alerts_sent enable row level security; -- no policies: service role only

grant all on public.live_weather_alerts to service_role;
grant select, insert, update, delete on public.live_weather_alerts to authenticated;
grant all on public.live_weather_alerts_sent to service_role;
-- (separately) revoke all on public.live_weather_alerts from anon;
-- (separately) revoke all on public.live_weather_alerts_sent from anon, authenticated;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'weather_alerts_key') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'weather_alerts_key',
      'Lets pg_cron call the weather-alerts Edge Function');
  end if;
end $$;

create or replace function public.weather_alerts_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_key), 0) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'weather_alerts_key' and s.decrypted_secret = p_key);
$$;
revoke all on function public.weather_alerts_key_ok(text) from public;
revoke all on function public.weather_alerts_key_ok(text) from anon, authenticated;
grant execute on function public.weather_alerts_key_ok(text) to service_role;

create or replace function public.weather_alerts_fire() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://noyocjcltrenwdovqrql.supabase.co/functions/v1/weather-alerts',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-job-key', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'weather_alerts_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000);
$$;
revoke all on function public.weather_alerts_fire() from public;
revoke all on function public.weather_alerts_fire() from anon, authenticated;
grant execute on function public.weather_alerts_fire() to service_role;

-- Every 10 minutes, only while someone has alerts on and a place to watch.
select cron.schedule('weather-alerts', '*/10 * * * *',
  $cron$select public.weather_alerts_fire() where exists (select 1 from public.live_weather_alerts where level <> 'off' and jsonb_array_length(places) > 0)$cron$);
