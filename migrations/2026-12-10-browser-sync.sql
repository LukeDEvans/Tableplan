-- Liv's browser: encrypted sync of bookmarks, history and tabs (BROWSER_DESIGN.md §10,
-- step 4; the owner 2026-12-09). One row per device per person: the device's whole browser
-- library, encrypted on the device with a key derived from the person's Personal Safe
-- vault key — Supabase holds ciphertext only. Never tableplan_states. Pulled only when
-- the browser opens (rows newer than the last pull), pushed when the library changes
-- (at most every couple of minutes), return=minimal. Applied 2026-12-10 via execute_sql.

create table if not exists public.live_browser_sync (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id text not null check (device_id ~ '^[0-9a-f-]{36}$'),
  kv integer not null check (kv >= 1),
  blob text not null check (char_length(blob) <= 4000000),
  updated_at timestamptz not null default now(),
  primary key (user_id, device_id)
);
create index if not exists live_browser_sync_user_updated on public.live_browser_sync (user_id, updated_at);
alter table public.live_browser_sync enable row level security;
create policy live_browser_sync_own on public.live_browser_sync
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.live_browser_sync as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.live_browser_sync to service_role;

-- Run separately:
revoke all on public.live_browser_sync from anon;
grant select, insert, update, delete on public.live_browser_sync to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261210060000', 'live_browser_sync', array['live_browser_sync (browser step 4: one encrypted library blob per device per person; own rows only; MFA policy)'], 'claude')
on conflict do nothing;
