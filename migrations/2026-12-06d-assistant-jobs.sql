-- Liv's standing jobs (AI_ASSISTANT_DESIGN.md decision #28; assistant-jobs.js).
-- A job runs on chosen days at a time in the person's time zone. Created by asking
-- Liv (liv-mcp create_job, after the person approves it); listed, paused, edited and
-- deleted under Settings › Assistant › Jobs. pg_cron looks every 5 minutes and calls
-- liv-assistant only when a job is due; liv-assistant claims due jobs
-- (assistant_jobs_claim) and runs each as its owner. Results go to the owner's chat,
-- sealed (#29). Applied 2026-12-06 via execute_sql.

create table if not exists public.assistant_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  instruction text not null check (char_length(instruction) between 5 and 2000),
  kind text not null default 'time' check (kind in ('time', 'event')),
  schedule jsonb not null,
  tz text not null default 'America/Chicago' check (char_length(tz) <= 64),
  paused boolean not null default false,
  next_run_at timestamptz,
  running_since timestamptz,
  last_run_at timestamptz,
  last_status text check (last_status is null or last_status in ('done', 'needs_you', 'failed', 'skipped')),
  last_note text check (last_note is null or char_length(last_note) <= 200),
  runs integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistant_jobs_due on public.assistant_jobs (next_run_at) where not paused;
create index if not exists assistant_jobs_user on public.assistant_jobs (user_id);

alter table public.assistant_jobs enable row level security;
create policy assistant_jobs_own_read on public.assistant_jobs
  for select to authenticated using (user_id = (select auth.uid()));
create policy assistant_jobs_own_update on public.assistant_jobs
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy assistant_jobs_own_delete on public.assistant_jobs
  for delete to authenticated using (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_jobs as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.assistant_jobs to service_role;

-- Claims up to p_limit due jobs (skips ones another run holds, unless stuck 15 min).
create or replace function public.assistant_jobs_claim(p_limit integer) returns setof public.assistant_jobs
language sql security definer set search_path = '' as $$
  update public.assistant_jobs j set running_since = now()
  where j.id in (
    select id from public.assistant_jobs
    where not paused and next_run_at <= now()
      and (running_since is null or running_since < now() - interval '15 minutes')
    order by next_run_at
    limit greatest(1, least(p_limit, 5))
    for update skip locked)
  returning j.*;
$$;
revoke all on function public.assistant_jobs_claim(integer) from public, anon, authenticated;
grant execute on function public.assistant_jobs_claim(integer) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'liv_jobs_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'liv_jobs_key', 'Lets pg_cron start due Liv jobs in liv-assistant');
  end if;
end $$;

create or replace function public.liv_jobs_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_key), 0) >= 32 and exists (
    select 1 from vault.decrypted_secrets s where s.name = 'liv_jobs_key' and s.decrypted_secret = p_key);
$$;
revoke all on function public.liv_jobs_key_ok(text) from public, anon, authenticated;
grant execute on function public.liv_jobs_key_ok(text) to service_role;

-- liv-assistant checks sign-ins at Supabase's gateway, so the call carries the public
-- anon key (supabase-config.js) as its bearer; the job key is what lets it in.
create or replace function public.liv_jobs_fire() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://noyocjcltrenwdovqrql.supabase.co/functions/v1/liv-assistant',
    headers := jsonb_build_object('content-type', 'application/json',
      'authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5veW9jamNsdHJlbndkb3ZxcnFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzMjk5MjUsImV4cCI6MjA5MzkwNTkyNX0.UFs3GHdG2yuqOvPGXr6D8DjbvnTLzgC5-KGilg4Oc94',
      'x-jobs-key', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'liv_jobs_key')),
    body := '{"jobs":true}'::jsonb, timeout_milliseconds := 10000);
$$;
revoke all on function public.liv_jobs_fire() from public, anon, authenticated;
grant execute on function public.liv_jobs_fire() to service_role;

-- Only when a job is due (a cheap check in SQL — no jobs, no calls).
select cron.schedule('liv-jobs-run', '*/5 * * * *',
  $cron$select public.liv_jobs_fire() where exists (select 1 from public.assistant_jobs where not paused and next_run_at <= now() and (running_since is null or running_since < now() - interval '15 minutes'))$cron$);

-- Run separately:
revoke all on public.assistant_jobs from anon;
revoke all on public.assistant_jobs from authenticated;
grant select, delete on public.assistant_jobs to authenticated;
grant update (title, instruction, schedule, tz, paused, next_run_at, updated_at) on public.assistant_jobs to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206170000', 'assistant_jobs', array['assistant_jobs (#28 standing jobs) + own read/update/delete; assistant_jobs_claim; vault liv_jobs_key; liv_jobs_key_ok, liv_jobs_fire; cron liv-jobs-run every 5 min when a job is due'], 'claude')
on conflict do nothing;
