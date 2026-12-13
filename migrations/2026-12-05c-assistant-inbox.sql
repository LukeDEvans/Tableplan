-- Liv's chat inbox (AI_ASSISTANT_DESIGN.md): cards that arrive in a person's Liv
-- chat from outside the conversation.
--   #30 Duet's status cards (working / needs you / done / failed), one per job,
--       updated in place (liv-mcp `post_status`, keyed by user + source + ref).
--   #31 later: household question cards (from_user, answers, answer).
-- Written by the service role (liv-mcp); a person reads their own cards and may
-- mark them read or answer them. Applied 2026-12-05 via execute_sql.

create table if not exists public.assistant_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('duet', 'liv', 'household')),
  kind text not null check (kind in ('status', 'question')),
  ref text not null check (char_length(ref) between 1 and 64),
  title text not null check (char_length(title) between 1 and 120),
  status text check (status is null or status in ('working', 'needs_you', 'done', 'failed')),
  body text check (body is null or char_length(body) <= 4000),
  from_user uuid references auth.users(id) on delete set null,
  answers jsonb,
  answer text check (answer is null or char_length(answer) <= 500),
  answered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, source, ref)
);
create index if not exists assistant_inbox_unread on public.assistant_inbox (user_id, read_at, updated_at desc);

alter table public.assistant_inbox enable row level security;
create policy assistant_inbox_own_read on public.assistant_inbox
  for select to authenticated using (user_id = (select auth.uid()));
create policy assistant_inbox_own_update on public.assistant_inbox
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_inbox as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
-- Only read_at, answer and answered_at can be changed by the person.
grant select on public.assistant_inbox to authenticated;
grant update (read_at, answer, answered_at) on public.assistant_inbox to authenticated;
grant all on public.assistant_inbox to service_role;

-- Run separately (Supabase's default grants give authenticated everything):
revoke all on public.assistant_inbox from anon;
revoke insert, delete, truncate, references, trigger, update on public.assistant_inbox from authenticated;
grant update (read_at, answer, answered_at) on public.assistant_inbox to authenticated;
-- Also tightened the same day (2026-12-05b's tables kept default grants):
revoke insert, delete, truncate, references, trigger on public.assistant_model_pins from authenticated;
revoke truncate, references, trigger on public.assistant_budget_shares from authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261205130000', 'assistant_inbox', array['assistant_inbox (Duet status cards #30, household questions #31) + own read/update policies'], 'claude')
on conflict do nothing;
