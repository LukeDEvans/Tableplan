-- Liv finishes while the app is away (AI_ASSISTANT_DESIGN.md decision #29).
-- A reply the app didn't confirm reading waits in assistant_inbox, sealed to the
-- person's Liv key (only their devices open it — #21): `sealed` + `key_version`.
-- assistant_turn_marks: the app marks a turn "ack" (it read the whole reply) or "stop"
-- (the person tapped Stop); the gateway reads them with the service key.
-- Applied 2026-12-06 via execute_sql.

alter table public.assistant_inbox add column if not exists sealed text check (sealed is null or char_length(sealed) <= 600000);
alter table public.assistant_inbox add column if not exists key_version integer;

create table if not exists public.assistant_turn_marks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  turn_id text not null check (turn_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  kind text not null check (kind in ('ack', 'stop')),
  created_at timestamptz not null default now(),
  primary key (user_id, turn_id, kind)
);
alter table public.assistant_turn_marks enable row level security;
create policy assistant_turn_marks_own_insert on public.assistant_turn_marks
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_turn_marks as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.assistant_turn_marks to service_role;

-- Run separately:
revoke all on public.assistant_turn_marks from anon;
revoke all on public.assistant_turn_marks from authenticated;
grant insert (turn_id, kind) on public.assistant_turn_marks to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206150000', 'liv_away', array['assistant_inbox.sealed + key_version; assistant_turn_marks (ack/stop) — #29 Liv finishes while the app is away'], 'claude')
on conflict do nothing;
