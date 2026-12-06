-- Liv's memory (AI_ASSISTANT_DESIGN.md step 4; decisions #12–#15, #21, #22 and the
-- three memory decisions of 2026-12-05: keys from the Personal Safe, Duet sees
-- Household memory only, Face ID once per app session).
--
--   assistant_liv_keys        each person's Liv box PUBLIC key per Personal vault key
--                             version (assistant-memory-crypto.js). The server seals
--                             new facts to it; it can't open them.
--   assistant_memory_personal Personal facts as sealed boxes — readable only on the
--                             person's own devices. Never Duet, never the owner.
--   assistant_memory_household the shared Household layer, plain text like other
--                             household data: every member reads it, only the
--                             household's admin edits or deletes (#14). Duet reads it.
--   assistant_chats           synced chats, encrypted with the person's chat key (#15).
--
-- Additive only. Revokes are run separately. Applied 2026-12-05 via execute_sql.

create table if not exists public.assistant_liv_keys (
  user_id uuid not null references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  box_pub text not null check (char_length(box_pub) between 40 and 64),
  created_at timestamptz not null default now(),
  primary key (user_id, key_version)
);
alter table public.assistant_liv_keys enable row level security;
create policy assistant_liv_keys_own on public.assistant_liv_keys
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_liv_keys as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert on public.assistant_liv_keys to authenticated;
grant all on public.assistant_liv_keys to service_role;

create table if not exists public.assistant_memory_personal (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  sealed text not null check (char_length(sealed) <= 4096),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists assistant_memory_personal_user on public.assistant_memory_personal (user_id, created_at);
alter table public.assistant_memory_personal enable row level security;
create policy assistant_memory_personal_own on public.assistant_memory_personal
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_memory_personal as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert, update, delete on public.assistant_memory_personal to authenticated;
grant all on public.assistant_memory_personal to service_role;

create table if not exists public.assistant_memory_household (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.live_groups(id) on delete cascade,
  text text not null check (char_length(text) between 2 and 500),
  source text not null default 'auto' check (source in ('auto', 'told', 'edited')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists assistant_memory_household_group on public.assistant_memory_household (group_id, created_at);
alter table public.assistant_memory_household enable row level security;
-- Every member of the household reads it.
create policy assistant_memory_household_read on public.assistant_memory_household
  for select to authenticated using (exists (
    select 1 from public.live_group_members m where m.group_id = assistant_memory_household.group_id and m.user_id = (select auth.uid())));
-- Only the household's admin adds, edits or deletes (#14).
create policy assistant_memory_household_admin on public.assistant_memory_household
  for all to authenticated using (exists (
    select 1 from public.live_group_members m where m.group_id = assistant_memory_household.group_id and m.user_id = (select auth.uid()) and m.role = 'admin'))
  with check (exists (
    select 1 from public.live_group_members m where m.group_id = assistant_memory_household.group_id and m.user_id = (select auth.uid()) and m.role = 'admin'));
create policy require_mfa_when_enrolled on public.assistant_memory_household as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert, update, delete on public.assistant_memory_household to authenticated;
grant all on public.assistant_memory_household to service_role;

create table if not exists public.assistant_chats (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  enc text not null check (char_length(enc) <= 750000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistant_chats_user on public.assistant_chats (user_id, updated_at desc);
alter table public.assistant_chats enable row level security;
create policy assistant_chats_own on public.assistant_chats
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_chats as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert, update, delete on public.assistant_chats to authenticated;
grant all on public.assistant_chats to service_role;

-- Run separately:
revoke all on public.assistant_liv_keys from anon;
revoke all on public.assistant_memory_personal from anon;
revoke all on public.assistant_memory_household from anon;
revoke all on public.assistant_chats from anon;
revoke update, delete on public.assistant_liv_keys from authenticated; -- a published key is never replaced (new versions insert)
revoke truncate, references, trigger on public.assistant_liv_keys, public.assistant_memory_personal, public.assistant_memory_household, public.assistant_chats from authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261205140000', 'assistant_memory', array['assistant_liv_keys, assistant_memory_personal (sealed), assistant_memory_household (admin edits), assistant_chats (encrypted)'], 'claude')
on conflict do nothing;
