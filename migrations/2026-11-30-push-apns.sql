-- Notifications Phase 2 (IOS_NOTIFICATIONS_DESIGN.md §6) + call rings (CALLS_DESIGN.md §2):
-- iPhone push tokens in live_push_subscriptions, written only by the `push` Edge Function
-- (supabase/functions/push, service role). Two kinds per iPhone:
--   platform 'apns'      — normal alerts (endpoint 'apns:<token>')
--   platform 'apns-voip' — call rings through PushKit (endpoint 'voip:<token>')
-- Web push rows keep platform 'web'. The design's per-(user, device) unique index becomes
-- per-(user, device, platform), since one iPhone has both kinds.
--
-- Additive only: no DROP. The anon revoke runs as its own statement.

alter table public.live_push_subscriptions
  add column if not exists platform          text not null default 'web',
  add column if not exists device_id         text,
  add column if not exists env               text,
  add column if not exists updated_at        timestamptz not null default now(),
  add column if not exists tested_at         timestamptz,
  add column if not exists scheduled_through timestamptz;  -- Phase 3 dedupe

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'live_push_subscriptions_platform_check') then
    alter table public.live_push_subscriptions add constraint live_push_subscriptions_platform_check
      check (platform in ('web', 'apns', 'apns-voip'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'live_push_subscriptions_env_check') then
    alter table public.live_push_subscriptions add constraint live_push_subscriptions_env_check
      check (env is null or env in ('production', 'sandbox'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'live_push_subscriptions_device_check') then
    alter table public.live_push_subscriptions add constraint live_push_subscriptions_device_check
      check (device_id is null or device_id ~ '^[A-Za-z0-9_-]{8,64}$');
  end if;
end $$;

create unique index if not exists live_push_subscriptions_user_device_platform
  on public.live_push_subscriptions (user_id, device_id, platform) where device_id is not null;

-- (separately) revoke all on public.live_push_subscriptions from anon;
