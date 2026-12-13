-- Liv's chat experience (AI_ASSISTANT_DESIGN.md step 6a):
--   #37 👍/👎 on every reply. Only the app owner's own 👎 keeps the request and reply
--       (they become eval cases); everyone else's row is a tally with no content (#21).
--       The database enforces it, not just the app.
--   #38 the owner's list of recent turns under Admin tools: model, cost and timing for
--       everyone, never content (assistant_usage holds none).
-- Additive only. Revokes are run separately. Applied 2026-12-06 via execute_sql.

create table if not exists public.assistant_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  rating text not null check (rating in ('up', 'down')),
  model text check (model is null or char_length(model) <= 80),
  note text check (note is null or char_length(note) <= 1000),
  request text check (request is null or char_length(request) <= 4000),
  reply text check (reply is null or char_length(reply) <= 8000),
  created_at timestamptz not null default now()
);
create index if not exists assistant_feedback_user on public.assistant_feedback (user_id, created_at desc);
alter table public.assistant_feedback enable row level security;
-- Add your own; content only when you're the app owner and it's a 👎.
create policy assistant_feedback_insert on public.assistant_feedback
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and ((note is null and request is null and reply is null) or (rating = 'down' and (select public.live_is_app_owner()))));
-- Read your own; the owner reads all (others' rows have no content to read).
create policy assistant_feedback_read on public.assistant_feedback
  for select to authenticated using (user_id = (select auth.uid()) or (select public.live_is_app_owner()));
create policy require_mfa_when_enrolled on public.assistant_feedback as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert on public.assistant_feedback to authenticated;
grant all on public.assistant_feedback to service_role;

-- Admin tools › Liv traces: the last turns across everyone — who, model, tokens, cost,
-- when. No content exists in assistant_usage to return. Owner only.
create or replace function public.assistant_recent_turns(p_limit integer default 100)
returns table (created_at timestamptz, display_name text, provider text, model text, tier text, reason text,
               input_tokens integer, output_tokens integer, cost_usd numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.live_is_app_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return query
    select u.created_at,
      (select m.display_name from public.live_group_members m where m.user_id = u.user_id order by m.joined_at limit 1),
      u.provider, u.model, u.tier, u.reason, u.input_tokens, u.output_tokens, u.cost_usd
    from public.assistant_usage u
    order by u.created_at desc
    limit least(greatest(coalesce(p_limit, 100), 1), 300);
end;
$$;
grant execute on function public.assistant_recent_turns(integer) to authenticated;

-- Feedback tallies for the owner (everyone's 👍/👎 by month, no content).
create or replace function public.assistant_feedback_tally()
returns table (month text, display_name text, up bigint, down bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.live_is_app_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return query
    select to_char(f.created_at at time zone 'America/Chicago', 'YYYY-MM'),
      (select m.display_name from public.live_group_members m where m.user_id = f.user_id order by m.joined_at limit 1),
      count(*) filter (where f.rating = 'up'), count(*) filter (where f.rating = 'down')
    from public.assistant_feedback f
    group by 1, 2 order by 1 desc, 2;
end;
$$;
grant execute on function public.assistant_feedback_tally() to authenticated;

-- Run separately:
revoke all on public.assistant_feedback from anon;
revoke update, delete, truncate, references, trigger on public.assistant_feedback from authenticated;
revoke all on function public.assistant_recent_turns(integer) from public, anon;
revoke all on function public.assistant_feedback_tally() from public, anon;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206060000', 'assistant_feedback_traces', array['assistant_feedback (content only for the owner''s 👎, enforced by policy); assistant_recent_turns(int), assistant_feedback_tally() owner only'], 'claude')
on conflict do nothing;
