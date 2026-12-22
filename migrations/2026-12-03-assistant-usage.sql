-- Liv assistant usage log + monthly spend (AI_ASSISTANT_DESIGN.md, decision 7:
-- $15/month in total, warn at $10; the owner, 2026-12-03).
--
-- One row per model call made by the liv-assistant Edge Function: who, which
-- model, token counts and cost. Never message content. The function sums the
-- month with assistant_month_spend() before each call to apply the cap.
--
-- Additive only.

create table if not exists public.assistant_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  provider text not null,
  model text not null,
  tier text not null,
  reason text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd numeric(12,6) not null default 0
);

create index if not exists assistant_usage_created_at on public.assistant_usage (created_at);
create index if not exists assistant_usage_user_created on public.assistant_usage (user_id, created_at);

alter table public.assistant_usage enable row level security;

-- A person can read their own rows (for a future "what Liv cost" view); only the
-- service role writes.
create policy assistant_usage_own_read on public.assistant_usage
  for select to authenticated using (user_id = (select auth.uid()));

create policy require_mfa_when_enrolled on public.assistant_usage as restrictive
  for all to authenticated
  using ((select public.session_meets_mfa()))
  with check ((select public.session_meets_mfa()));

revoke all on public.assistant_usage from anon, authenticated;
grant select on public.assistant_usage to authenticated;
grant select, insert on public.assistant_usage to service_role;

-- This calendar month's spend (Minneapolis time) across every Liv user.
create or replace function public.assistant_month_spend()
returns numeric
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce((select auth.role()), 'service_role') <> 'service_role' then
    raise exception 'server only' using errcode = '42501';
  end if;
  return coalesce((
    select sum(u.cost_usd) from public.assistant_usage u
    where u.created_at >= (date_trunc('month', now() at time zone 'America/Chicago') at time zone 'America/Chicago')
  ), 0);
end;
$$;

revoke all on function public.assistant_month_spend() from public, anon, authenticated;
grant execute on function public.assistant_month_spend() to service_role;
