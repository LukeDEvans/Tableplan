-- Liv's larger memory (AI_ASSISTANT_DESIGN.md "Third round"; the owner, 2026-12-22).
--   assistant_chat_archive    past chats, each encrypted on the device under the person's
--                             chat key (the history layer recall_memory searches).
--   assistant_server_access   the person's Liv keys wrapped to the liv-memory function's
--                             public key, written by their own device only when they turn
--                             on "Use my memory when Liv is closed". Deleting the row is
--                             the off switch. Never the Safe's vault key.
--   liv_memory_access_seed()  the server's half: a random seed in Supabase Vault that only
--                             the service role can read. NOT created here: null until it
--                             is, and then nobody can turn the switch on (the owner first
--                             closes the Netlify preview-variables gap, log 7f1f6fd6).
-- Additive only.

create table if not exists public.assistant_chat_archive (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  enc text not null check (char_length(enc) <= 400000),
  created_at timestamptz not null default now()
);
create index if not exists assistant_chat_archive_user on public.assistant_chat_archive (user_id, created_at desc);
alter table public.assistant_chat_archive enable row level security;
create policy assistant_chat_archive_own on public.assistant_chat_archive
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_chat_archive as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert, delete on public.assistant_chat_archive to authenticated;
grant all on public.assistant_chat_archive to service_role;

create table if not exists public.assistant_server_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  wrapped text not null check (char_length(wrapped) <= 40000),
  created_at timestamptz not null default now()
);
alter table public.assistant_server_access enable row level security;
create policy assistant_server_access_own on public.assistant_server_access
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_server_access as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select, insert, delete on public.assistant_server_access to authenticated;
grant all on public.assistant_server_access to service_role;

create or replace function public.liv_memory_access_seed() returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'liv_memory_access_seed' limit 1;
$$;

-- Run separately:
revoke all on public.assistant_chat_archive from anon;
revoke update, truncate, references, trigger on public.assistant_chat_archive from authenticated;
revoke all on public.assistant_server_access from anon;
revoke update, truncate, references, trigger on public.assistant_server_access from authenticated;
revoke all on function public.liv_memory_access_seed() from public, anon, authenticated;
grant execute on function public.liv_memory_access_seed() to service_role;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261222070000', 'liv_memory_layers', array['assistant_chat_archive, assistant_server_access, liv_memory_access_seed() (no seed yet)'], 'claude')
on conflict do nothing;

-- LATER, when the owner gives the go-ahead (creates the seed without showing it):
--   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'base64'), 'liv_memory_access_seed', 'liv-memory: opens the memory of people who turned on server access') is not null;
