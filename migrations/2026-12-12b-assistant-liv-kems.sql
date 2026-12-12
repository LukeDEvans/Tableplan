-- 2026-12-12 — Liv's memory, post-quantum (PQ_MIGRATION_DESIGN.md step 3): each
-- person's X-Wing public key per Personal vault key version, beside the box key in
-- assistant_liv_keys. Facts and away replies are sealed to both halves once it's here
-- (assistant-memory-crypto.js). Insert-only for the owner, like assistant_liv_keys:
-- a published key can't be replaced, and devices check it matches their Safe.
-- Additive only.

create table if not exists public.assistant_liv_kems (
  user_id uuid not null references auth.users(id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  kem_pub text not null check (char_length(kem_pub) between 1600 and 1700),
  created_at timestamptz not null default now(),
  primary key (user_id, key_version)
);
alter table public.assistant_liv_kems enable row level security;
create policy assistant_liv_kems_own on public.assistant_liv_kems
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy require_mfa_when_enrolled on public.assistant_liv_kems as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
revoke all on public.assistant_liv_kems from anon, authenticated;
grant select, insert on public.assistant_liv_kems to authenticated;
grant all on public.assistant_liv_kems to service_role;
