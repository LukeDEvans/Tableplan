-- Liv in the iPhone share sheet (AI_ASSISTANT_DESIGN.md #26; the owner, 2026-12-06: a
-- Liv share key, chat-only, revocable). One key per phone, minted by the
-- signed-in app through liv-assistant; only the SHA-256 of its secret is stored.
-- The person sees and revokes their own keys (Settings › Assistant); the hash is
-- never readable by the app. Applied 2026-12-06 via execute_sql.

create table if not exists public.assistant_share_keys (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null default 'iPhone' check (char_length(label) between 1 and 60),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists assistant_share_keys_user on public.assistant_share_keys (user_id);
alter table public.assistant_share_keys enable row level security;
create policy assistant_share_keys_own_read on public.assistant_share_keys
  for select to authenticated using (user_id = (select auth.uid()));
create policy assistant_share_keys_own_revoke on public.assistant_share_keys
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_share_keys as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant all on public.assistant_share_keys to service_role;

-- Run separately:
revoke all on public.assistant_share_keys from anon;
revoke all on public.assistant_share_keys from authenticated;
grant select (id, label, created_at, last_used_at, revoked_at) on public.assistant_share_keys to authenticated;
grant update (revoked_at) on public.assistant_share_keys to authenticated;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206190000', 'assistant_share_keys', array['assistant_share_keys (#26 Liv share sheet: per-phone key, hash only; own read of label/dates, own revoke)'], 'claude')
on conflict do nothing;
