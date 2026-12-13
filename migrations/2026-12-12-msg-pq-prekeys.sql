-- PQXDH (PQ_MIGRATION_DESIGN.md step 2): each messaging device's signed ML-KEM-1024
-- prekeys. One "last" (last resort, kept and rotated) and a batch of "one" (one-time,
-- deleted when claimed). Public keys and signatures only; the seeds stay on the device.
-- Additive: nothing existing changes, and an older build ignores this table.

create table if not exists public.msg_pq_prekeys (
  device_id     uuid not null references public.msg_devices (device_id) on delete cascade,
  kind          text not null check (kind in ('last', 'one')),
  prekey_id     integer not null check (prekey_id >= 0),
  pub           text not null check (char_length(pub) = 2091 and pub ~ '^[A-Za-z0-9_-]+$'),
  sig           text not null check (sig ~ '^[A-Za-z0-9_-]{86}$'),
  created_at_ms bigint not null check (created_at_ms > 0),
  primary key (device_id, kind, prekey_id)
);

alter table public.msg_pq_prekeys enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'msg_pq_prekeys' and policyname = 'msg pq prekeys: add own') then
    execute $p$create policy "msg pq prekeys: add own" on public.msg_pq_prekeys
  for insert to authenticated with check (
    exists (select 1 from public.msg_devices d where d.device_id = msg_pq_prekeys.device_id and d.user_id = (select auth.uid()) and d.revoked_at is null))$p$;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'msg_pq_prekeys' and policyname = 'msg pq prekeys: delete own') then
    execute $p$create policy "msg pq prekeys: delete own" on public.msg_pq_prekeys
  for delete to authenticated using (
    exists (select 1 from public.msg_devices d where d.device_id = msg_pq_prekeys.device_id and d.user_id = (select auth.uid())))$p$;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'msg_pq_prekeys' and policyname = 'msg pq prekeys: read own') then
    execute $p$create policy "msg pq prekeys: read own" on public.msg_pq_prekeys
  for select to authenticated using (
    exists (select 1 from public.msg_devices d where d.device_id = msg_pq_prekeys.device_id and d.user_id = (select auth.uid())))$p$;
  end if;
end $$;
-- The authenticator-code rule every user table carries (CLAUDE.md, 2026-11-17).
do $$ begin
  if exists (select 1 from pg_proc where proname = 'session_meets_mfa')
     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'msg_pq_prekeys' and policyname = 'require_mfa_when_enrolled') then
    execute $p$create policy require_mfa_when_enrolled on public.msg_pq_prekeys as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()))$p$;
  end if;
end $$;

revoke all on public.msg_pq_prekeys from anon, authenticated, public;
grant select, insert, delete on public.msg_pq_prekeys to authenticated;
grant all on public.msg_pq_prekeys to service_role;

-- A PQ prekey of a device I may reach: a one-time key if any are left (taken and
-- deleted), else its newest last-resort key (kept). Empty when the device has
-- published none (an older build): the caller then uses classic X3DH. Same guards as
-- msg_claim_prekey: the authenticator-code rule, the hourly claim budget, and
-- msg_can_see (contacts, or someone I share a conversation with — 2026-12-12).
create or replace function public.msg_claim_pq_prekey(p_device uuid)
returns table (kind text, prekey_id integer, pub text, sig text, created_at_ms bigint)
language plpgsql security definer set search_path = ''
as $$
declare v_owner uuid;
begin
  if not public.session_meets_mfa() then raise exception 'authenticator code' using errcode = '42501'; end if;
  select d.user_id into v_owner from public.msg_devices d where d.device_id = p_device and d.revoked_at is null;
  if v_owner is null or not public.msg_can_see(v_owner) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform public.msg_rate_take('claim', 1, 200);
  return query
    delete from public.msg_pq_prekeys p
    where (p.device_id, p.kind, p.prekey_id) = (
      select k.device_id, k.kind, k.prekey_id from public.msg_pq_prekeys k
      where k.device_id = p_device and k.kind = 'one' order by k.prekey_id limit 1 for update skip locked)
    returning p.kind, p.prekey_id, p.pub, p.sig, p.created_at_ms;
  if found then return; end if;
  return query
    select k.kind, k.prekey_id, k.pub, k.sig, k.created_at_ms from public.msg_pq_prekeys k
    where k.device_id = p_device and k.kind = 'last' order by k.prekey_id desc limit 1;
end;
$$;
revoke all on function public.msg_claim_pq_prekey(uuid) from public, anon;
grant execute on function public.msg_claim_pq_prekey(uuid) to authenticated;

-- The classic one-time prekey claim gets the same reach as device reads (msg_can_see,
-- 2026-12-12): before this, a group mixing Household and Business people could read
-- each other's devices but not claim their prekeys, so those devices were skipped.
create or replace function public.msg_claim_prekey(p_device uuid)
returns table (prekey_id integer, pub text)
language plpgsql security definer set search_path = ''
as $$
declare v_owner uuid;
begin
  if not public.session_meets_mfa() then raise exception 'authenticator code' using errcode = '42501'; end if;
  select d.user_id into v_owner from public.msg_devices d where d.device_id = p_device and d.revoked_at is null;
  if v_owner is null or not public.msg_can_see(v_owner) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform public.msg_rate_take('claim', 1, 200);
  return query
    delete from public.msg_prekeys p
    where (p.device_id, p.prekey_id) = (
      select k.device_id, k.prekey_id from public.msg_prekeys k
      where k.device_id = p_device order by k.prekey_id limit 1 for update skip locked)
    returning p.prekey_id, p.pub;
end;
$$;

-- A removed device's PQ prekeys go at once (classic prekeys go in msg_prune).
create or replace function public.msg_pq_prekeys_on_revoke()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.revoked_at is not null and old.revoked_at is null then
    delete from public.msg_pq_prekeys where device_id = new.device_id;
  end if;
  return new;
end;
$$;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'msg_devices_pq_revoke') then
    create trigger msg_devices_pq_revoke after update of revoked_at on public.msg_devices
      for each row execute function public.msg_pq_prekeys_on_revoke();
  end if;
end $$;
