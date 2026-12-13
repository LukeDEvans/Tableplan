-- Liv's automatic memory pass (AI_ASSISTANT_DESIGN.md #13; step 4c). The liv-memory
-- Edge Function records each Haiku batch it starts here (ids and status only — never
-- chat text or facts) and pg_cron calls it every 20 minutes to collect ended batches.
-- Additive only. To stop the job: select cron.unschedule('liv-memory-collect');
-- Applied 2026-12-05 via execute_sql.

create table if not exists public.assistant_memory_jobs (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  batch_id text not null check (char_length(batch_id) between 1 and 200),
  status text not null default 'pending' check (status in ('pending', 'done', 'expired', 'failed')),
  facts integer,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists assistant_memory_jobs_pending on public.assistant_memory_jobs (status, created_at);
create index if not exists assistant_memory_jobs_user on public.assistant_memory_jobs (user_id, created_at desc);
alter table public.assistant_memory_jobs enable row level security;
-- Server only: no policies for the app's roles.
grant all on public.assistant_memory_jobs to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'liv_memory_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'liv_memory_key', 'Lets pg_cron call the liv-memory Edge Function');
  end if;
end $$;

create or replace function public.liv_memory_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(length(p_key), 0) >= 32 and exists (
    select 1 from vault.decrypted_secrets s where s.name = 'liv_memory_key' and s.decrypted_secret = p_key);
$$;
grant execute on function public.liv_memory_key_ok(text) to service_role;

create or replace function public.liv_memory_fire() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://noyocjcltrenwdovqrql.supabase.co/functions/v1/liv-memory',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-memory-key', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'liv_memory_key')),
    body := '{}'::jsonb, timeout_milliseconds := 20000);
$$;
grant execute on function public.liv_memory_fire() to service_role;

-- Only when something is pending (a cheap check in SQL, so an idle household makes no calls).
select cron.schedule('liv-memory-collect', '*/20 * * * *',
  $cron$select public.liv_memory_fire() where exists (select 1 from public.assistant_memory_jobs where status = 'pending')$cron$);

-- Run separately:
revoke all on public.assistant_memory_jobs from anon, authenticated;
revoke all on function public.liv_memory_key_ok(text) from public, anon, authenticated;
revoke all on function public.liv_memory_fire() from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261205150000', 'liv_memory_pass', array['assistant_memory_jobs; vault liv_memory_key; liv_memory_key_ok, liv_memory_fire; cron liv-memory-collect every 20 min when jobs are pending'], 'claude')
on conflict do nothing;
