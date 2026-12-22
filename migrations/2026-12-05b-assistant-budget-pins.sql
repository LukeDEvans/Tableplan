-- Liv assistant: per-person budget shares and pinned model versions
-- (AI_ASSISTANT_DESIGN.md decisions #20 and #23; the owner, 2026-12-05).
--
-- #20 The $15 monthly total is divided per person. A person with no row here gets
--     an even split of what the explicit shares leave over, among everyone with
--     a household. Only the app owner sets shares (Settings › Liv › Budget).
-- #23 The gateway uses exact model versions from assistant_model_pins. A newer
--     version replaces a pin only after the evals pass (the eval runner writes
--     the row with the service role and keeps the previous id for a one-tap revert).
--
-- Additive only.

create table if not exists public.assistant_budget_shares (
  user_id uuid primary key references auth.users(id) on delete cascade,
  share_usd numeric(8,2) not null check (share_usd >= 0 and share_usd <= 100),
  updated_at timestamptz not null default now()
);
alter table public.assistant_budget_shares enable row level security;

-- A person sees their own share; the owner sees and sets everyone's.
create policy assistant_budget_shares_read on public.assistant_budget_shares
  for select to authenticated using (user_id = (select auth.uid()) or (select public.live_is_app_owner()));
create policy assistant_budget_shares_owner_write on public.assistant_budget_shares
  for all to authenticated using ((select public.live_is_app_owner())) with check ((select public.live_is_app_owner()));
create policy require_mfa_when_enrolled on public.assistant_budget_shares as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
revoke all on public.assistant_budget_shares from anon;
grant select, insert, update, delete on public.assistant_budget_shares to authenticated;
grant all on public.assistant_budget_shares to service_role;

create table if not exists public.assistant_model_pins (
  tier text primary key check (tier in ('haiku', 'sonnet', 'opus')),
  model_id text not null,
  previous_model_id text,
  eval_score numeric(5,2),
  safety_failures integer,
  switched_at timestamptz not null default now(),
  note text check (note is null or char_length(note) <= 500)
);
alter table public.assistant_model_pins enable row level security;
-- The owner can read pins (Settings › Liv › Model shows them) and revert one;
-- everything else is the service role (gateway reads, eval runner writes).
create policy assistant_model_pins_owner on public.assistant_model_pins
  for all to authenticated using ((select public.live_is_app_owner())) with check ((select public.live_is_app_owner()));
create policy require_mfa_when_enrolled on public.assistant_model_pins as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
revoke all on public.assistant_model_pins from anon;
grant select, update on public.assistant_model_pins to authenticated;
grant all on public.assistant_model_pins to service_role;

insert into public.assistant_model_pins (tier, model_id, note) values
  ('haiku', 'claude-haiku-5-5', 'initial pin'),
  ('sonnet', 'claude-sonnet-5-5', 'initial pin'),
  ('opus', 'claude-opus-5-5', 'initial pin')
on conflict (tier) do nothing;

-- Everything the gateway needs for one person in one round trip (service role only):
-- the month's total, this person's spend, the explicit shares, how many people
-- have a household, and the pins.
create or replace function public.assistant_budget_state(p_user uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  since timestamptz := (date_trunc('month', now() at time zone 'America/Chicago') at time zone 'America/Chicago');
begin
  if coalesce((select auth.role()), 'service_role') <> 'service_role' then
    raise exception 'server only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'total', coalesce((select sum(u.cost_usd) from public.assistant_usage u where u.created_at >= since), 0),
    'person', coalesce((select sum(u.cost_usd) from public.assistant_usage u where u.created_at >= since and u.user_id = p_user), 0),
    'shares', coalesce((select jsonb_object_agg(s.user_id::text, s.share_usd) from public.assistant_budget_shares s), '{}'::jsonb),
    'people', (select array_agg(distinct m.user_id::text) from public.live_group_members m),
    'pins', coalesce((select jsonb_object_agg(p.tier, p.model_id) from public.assistant_model_pins p), '{}'::jsonb)
  );
end;
$$;
revoke all on function public.assistant_budget_state(uuid) from public, anon, authenticated;
grant execute on function public.assistant_budget_state(uuid) to service_role;

-- The owner's view of every person's spend this month (Settings › Liv › Budget).
create or replace function public.assistant_month_by_person()
returns table (user_id uuid, spent numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.live_is_app_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return query
    select u.user_id, sum(u.cost_usd) from public.assistant_usage u
    where u.created_at >= (date_trunc('month', now() at time zone 'America/Chicago') at time zone 'America/Chicago')
    group by u.user_id;
end;
$$;
revoke all on function public.assistant_month_by_person() from public, anon;
grant execute on function public.assistant_month_by_person() to authenticated;

-- Everyone with a household, for the owner's budget list (names as each household
-- shows them). Owner only.
create or replace function public.assistant_people_for_owner()
returns table (user_id uuid, display_name text, group_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.live_is_app_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return query select distinct on (m.user_id) m.user_id, m.display_name, m.group_id
    from public.live_group_members m order by m.user_id, m.joined_at;
end;
$$;
revoke all on function public.assistant_people_for_owner() from public, anon;
grant execute on function public.assistant_people_for_owner() to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261205120000', 'assistant_budget_pins', array['assistant_budget_shares, assistant_model_pins (+ initial pins), assistant_budget_state(uuid), assistant_month_by_person(), assistant_people_for_owner()'], 'claude')
on conflict do nothing;
