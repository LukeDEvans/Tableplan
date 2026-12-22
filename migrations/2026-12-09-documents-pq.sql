-- Post-quantum hybrid sealing for the Safe's vault keys (PQ_MIGRATION_DESIGN.md,
-- The owner 2026-12-09).
--
-- Until now a vault key reached a device sealed to that device's X25519 box key, and
-- reached the recovery sheet sealed to an X25519 recovery key. These tables hold the
-- same things sealed with X-Wing (ML-KEM-768 + X25519), so copying them today and
-- breaking X25519 later isn't enough to open the Safe.
--
--   doc_device_kems        a device's hybrid public key, signed by the device (bound to
--                          its box key); like doc_device_boxes
--   doc_vault_pq_grants    a vault key sealed to one device's hybrid key; like
--                          doc_vault_grants (same doc_grant_ok check)
--   doc_recovery_kems      a person's hybrid recovery public key, signed by their
--                          identity, at their recovery generation
--   doc_recovery_pq_wraps  newer vault keys sealed to that key; like doc_recovery_wraps
--
-- The old tables stay: older app builds still read and write them during the switch.
-- Nothing here is trusted for security; every row is verified on the device.
--
-- Additive only: four tables, policies and grants. No DROP.

create table if not exists public.doc_device_kems (
  device_id  uuid primary key references public.msg_devices (device_id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  kem_pub    text not null unique check (kem_pub ~ '^[A-Za-z0-9_-]+$' and char_length(kem_pub) = 1622),
  kem_sig    text not null check (kem_sig ~ '^[A-Za-z0-9_-]{86}$'),
  created_at timestamptz not null default now()
);
create index if not exists doc_device_kems_user on public.doc_device_kems (user_id);

create table if not exists public.doc_vault_pq_grants (
  id                bigint generated always as identity primary key,
  vault_id          uuid not null references public.doc_vaults (id) on delete cascade,
  key_version       integer not null check (key_version >= 1),
  device_id         uuid not null references public.msg_devices (device_id) on delete cascade,
  sealed            text not null check (sealed ~ '^[A-Za-z0-9_-]+$' and char_length(sealed) between 1500 and 1700),
  granter_user_id   uuid not null references auth.users (id) on delete cascade,
  granter_device_id uuid not null,
  granter_sig       text not null check (granter_sig ~ '^[A-Za-z0-9_-]{86}$'),
  created_at        timestamptz not null default now()
);
create index if not exists doc_vault_pq_grants_device on public.doc_vault_pq_grants (vault_id, key_version, device_id);

create table if not exists public.doc_recovery_kems (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  generation integer not null check (generation >= 1),
  kem_pub    text not null check (kem_pub ~ '^[A-Za-z0-9_-]+$' and char_length(kem_pub) = 1622),
  sig        text not null check (sig ~ '^[A-Za-z0-9_-]{86}$'),
  updated_at timestamptz not null default now()
);

create table if not exists public.doc_recovery_pq_wraps (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  vault_id    uuid not null references public.doc_vaults (id) on delete cascade,
  key_version integer not null check (key_version >= 1),
  wrapped     text not null check (wrapped ~ '^[A-Za-z0-9_-]+$' and char_length(wrapped) between 1500 and 1700),
  created_at  timestamptz not null default now()
);
create index if not exists doc_recovery_pq_wraps_user on public.doc_recovery_pq_wraps (user_id, vault_id);

alter table public.doc_device_kems enable row level security;
alter table public.doc_vault_pq_grants enable row level security;
alter table public.doc_recovery_kems enable row level security;
alter table public.doc_recovery_pq_wraps enable row level security;

do $$
declare p record;
begin
  for p in select * from (values
    ('doc_device_kems', 'doc kems: read household', $q$for select to authenticated using ((select public.doc_shares_group(user_id)))$q$),
    ('doc_device_kems', 'doc kems: add own', $q$for insert to authenticated with check (user_id = (select auth.uid()) and exists (select 1 from public.msg_devices d where d.device_id = doc_device_kems.device_id and d.user_id = (select auth.uid()) and d.revoked_at is null))$q$),
    ('doc_device_kems', 'doc kems: remove own', $q$for delete to authenticated using (user_id = (select auth.uid()))$q$),

    ('doc_vault_pq_grants', 'doc pq grants: read in my vaults', $q$for select to authenticated using ((select public.doc_can_access(public.doc_vault_scope(vault_id))))$q$),
    ('doc_vault_pq_grants', 'doc pq grants: give', $q$for insert to authenticated with check ((select public.doc_grant_ok(vault_id, device_id, granter_user_id, granter_device_id)))$q$),
    ('doc_vault_pq_grants', 'doc pq grants: withdraw my own', $q$for delete to authenticated using (granter_user_id = (select auth.uid()) or exists (select 1 from public.msg_devices d where d.device_id = doc_vault_pq_grants.device_id and d.user_id = (select auth.uid())))$q$),

    ('doc_recovery_kems', 'doc recovery kems: read own', $q$for select to authenticated using (user_id = (select auth.uid()))$q$),
    ('doc_recovery_kems', 'doc recovery kems: add own', $q$for insert to authenticated with check (user_id = (select auth.uid()))$q$),
    ('doc_recovery_kems', 'doc recovery kems: replace own', $q$for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))$q$),

    ('doc_recovery_pq_wraps', 'doc recovery pq wraps: read own', $q$for select to authenticated using (user_id = (select auth.uid()))$q$),
    ('doc_recovery_pq_wraps', 'doc recovery pq wraps: add own', $q$for insert to authenticated with check (user_id = (select auth.uid()) and (select public.doc_can_access(public.doc_vault_scope(vault_id))))$q$),
    ('doc_recovery_pq_wraps', 'doc recovery pq wraps: remove own', $q$for delete to authenticated using (user_id = (select auth.uid()))$q$)
  ) as t(tbl, name, body) loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = p.name) then
      execute format('create policy %I on public.%I %s', p.name, p.tbl, p.body);
    end if;
  end loop;
  for p in select * from (values ('doc_device_kems'), ('doc_vault_pq_grants'), ('doc_recovery_kems'), ('doc_recovery_pq_wraps')) as t(tbl) loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = 'require_mfa_when_enrolled') then
      execute format('create policy require_mfa_when_enrolled on public.%I as restrictive for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()))', p.tbl);
    end if;
  end loop;
end $$;

-- Supabase's default privileges grant new tables to anon and authenticated; take
-- everything back and grant only what each needs.
revoke all on public.doc_device_kems, public.doc_vault_pq_grants, public.doc_recovery_kems, public.doc_recovery_pq_wraps
  from public, anon, authenticated;

grant select, insert, delete on public.doc_device_kems to authenticated;
grant select, insert, delete on public.doc_vault_pq_grants to authenticated;
grant select, insert on public.doc_recovery_kems to authenticated;
grant update (generation, kem_pub, sig) on public.doc_recovery_kems to authenticated;
grant select, insert, delete on public.doc_recovery_pq_wraps to authenticated;

grant all on public.doc_device_kems to service_role;
grant all on public.doc_vault_pq_grants to service_role;
grant all on public.doc_recovery_kems to service_role;
grant all on public.doc_recovery_pq_wraps to service_role;
