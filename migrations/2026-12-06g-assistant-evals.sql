-- Liv's evals (AI_ASSISTANT_DESIGN.md step 11; #9, #23, #36). A run walks the eval
-- set (assistant-evals.js) against one model, a few items per step: pg_cron calls
-- liv-assistant every 2 minutes only while a run is going, and once a week to
-- check Anthropic's model list for newer versions. Their cost is logged in
-- assistant_usage against the app owner (owner, 2026-12-06: inside the $15). Rows
-- are service-only; the owner reads them through liv-assistant.
-- Applied 2026-12-06 via execute_sql.

create table if not exists public.assistant_eval_runs (
  id uuid primary key default gen_random_uuid(),
  tier text not null check (tier in ('haiku', 'sonnet', 'opus', 'local')),
  model_id text not null check (char_length(model_id) between 3 and 120),
  kind text not null check (kind in ('baseline', 'candidate', 'manual')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'skipped', 'failed')),
  cursor integer not null default 0,
  results jsonb not null default '[]'::jsonb,
  summary jsonb,
  cost_usd numeric not null default 0,
  note text check (note is null or char_length(note) <= 400),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  stepping_since timestamptz
);
create index if not exists assistant_eval_runs_open on public.assistant_eval_runs (status, started_at);
alter table public.assistant_eval_runs enable row level security;
create policy require_mfa_when_enrolled on public.assistant_eval_runs as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.assistant_eval_runs to service_role;

-- The same Vault key and anon bearer as the jobs runner, with a body of its own.
create or replace function public.liv_evals_fire(p_what text) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://noyocjcltrenwdovqrql.supabase.co/functions/v1/liv-assistant',
    headers := jsonb_build_object('content-type', 'application/json',
      'authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5veW9jamNsdHJlbndkb3ZxcnFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzMjk5MjUsImV4cCI6MjA5MzkwNTkyNX0.UFs3GHdG2yuqOvPGXr6D8DjbvnTLzgC5-KGilg4Oc94',
      'x-jobs-key', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'liv_jobs_key')),
    body := jsonb_build_object('evals', p_what), timeout_milliseconds := 10000);
$$;

select cron.schedule('liv-evals-step', '*/2 * * * *',
  $cron$select public.liv_evals_fire('step') where exists (select 1 from public.assistant_eval_runs where status = 'running' and (stepping_since is null or stepping_since < now() - interval '4 minutes'))$cron$);
-- Mondays 9:13 AM Chicago (15:13 UTC; 14:13 in summer is fine either way).
select cron.schedule('liv-evals-check', '13 15 * * 1', $cron$select public.liv_evals_fire('check')$cron$);

-- Run separately:
revoke all on public.assistant_eval_runs from anon, authenticated;
revoke all on function public.liv_evals_fire(text) from public, anon, authenticated;
grant execute on function public.liv_evals_fire(text) to service_role;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206200000', 'assistant_evals', array['assistant_eval_runs (step 11 evals, service-only); liv_evals_fire; cron liv-evals-step (every 2 min while a run is going) and liv-evals-check (weekly)'], 'claude')
on conflict do nothing;
