-- Liv's browser: bookmark folders shared with the household (owner 2026-12-10: no
-- permanent shared folder; a new folder can be made "shared with household"). One row
-- per shared folder: the folder and its bookmarks, encrypted on the phone with a key
-- derived from the Household Safe vault key — Supabase holds ciphertext only. Readable
-- and writable by the household's members only; never tableplan_states. Pulled when the
-- browser opens (rows newer than the last pull), pushed when a shared folder changes,
-- return=minimal. Applied 2026-12-10 via execute_sql.

create table if not exists public.live_browser_shared (
  group_id uuid not null,
  folder_id text not null check (folder_id ~ '^[0-9A-Fa-f-]{36}$'),
  author uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kv integer not null check (kv >= 1),
  blob text not null check (char_length(blob) <= 2000000),
  updated_at timestamptz not null default now(),
  primary key (group_id, folder_id)
);
create index if not exists live_browser_shared_group_updated on public.live_browser_shared (group_id, updated_at);
alter table public.live_browser_shared enable row level security;
create policy live_browser_shared_members_read on public.live_browser_shared
  for select to authenticated using (exists (select 1 from public.live_group_members m where m.group_id = live_browser_shared.group_id and m.user_id = (select auth.uid())));
create policy live_browser_shared_members_insert on public.live_browser_shared
  for insert to authenticated with check (author = (select auth.uid()) and exists (select 1 from public.live_group_members m where m.group_id = live_browser_shared.group_id and m.user_id = (select auth.uid())));
create policy live_browser_shared_members_update on public.live_browser_shared
  for update to authenticated
  using (exists (select 1 from public.live_group_members m where m.group_id = live_browser_shared.group_id and m.user_id = (select auth.uid())))
  with check (author = (select auth.uid()) and exists (select 1 from public.live_group_members m where m.group_id = live_browser_shared.group_id and m.user_id = (select auth.uid())));
create policy require_mfa_when_enrolled on public.live_browser_shared as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.live_browser_shared to service_role;

-- Run separately:
revoke all on public.live_browser_shared from anon;
grant select, insert, update on public.live_browser_shared to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261210140000', 'live_browser_shared', array['live_browser_shared (shared bookmark folders: one encrypted blob per folder per household; members only; MFA policy)'], 'claude')
on conflict do nothing;
