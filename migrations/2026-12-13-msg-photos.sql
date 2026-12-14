-- Photos in Messages (MESSAGING_DESIGN.md §20). Additive only; re-runnable.
--
-- A photo is encrypted on the sender's device with a fresh key and uploaded to R2 at
-- 'm/<blob id>' through the doc-storage Edge Function (tier "msg"). The key and the
-- ciphertext's hash travel inside the Double Ratchet envelope, so neither Supabase nor
-- R2 can read it. This table only says who may fetch each blob:
--   • the sender claims an id before uploading, naming the people it's for (the
--     conversation's members; each a contact or someone they share a conversation with);
--   • only the sender and those people get a download link;
--   • only the sender gets a delete link.
-- R2 deletes 'm/' objects after 30 days (bucket lifecycle rule); a delete-for-everyone
-- removes it at once. Rows older than 31 days are cleared by the next claim from
-- anyone. Nothing here holds a key.

create table if not exists public.msg_blobs (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  readers uuid[] not null,
  size integer not null check (size between 1 and 6291456),
  created_at timestamptz not null default now()
);
alter table public.msg_blobs enable row level security;
revoke all on table public.msg_blobs from anon, authenticated;
grant all on table public.msg_blobs to service_role;
-- No client policies: only the functions below touch it.
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'msg_blobs' and policyname = 'require_mfa_when_enrolled') then
    create policy require_mfa_when_enrolled on public.msg_blobs as restrictive for all to authenticated
      using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
  end if;
end $$;
create index if not exists msg_blobs_owner_created on public.msg_blobs (owner, created_at);
create index if not exists msg_blobs_created on public.msg_blobs (created_at);

-- Claim a new blob id for an upload of p_size bytes, readable by p_readers.
create or replace function public.msg_blob_claim(p_blob uuid, p_size integer, p_readers uuid[])
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_uid uuid := (select auth.uid()); v_r uuid; v_n integer;
begin
  if v_uid is null or not (select public.session_meets_mfa()) then return false; end if;
  if p_blob is null or p_size is null or p_size < 1 or p_size > 6291456 then return false; end if;
  if p_readers is null or cardinality(p_readers) < 1 or cardinality(p_readers) > 33 then return false; end if;
  if not exists (select 1 from public.msg_identities i where i.user_id = v_uid) then return false; end if;
  foreach v_r in array p_readers loop
    if not public.msg_can_see(v_r) then return false; end if; -- a contact, or someone I share a conversation with
  end loop;
  -- At most 60 photos an hour per person (counted here; msg_rate's kinds are fixed).
  if (select count(*) from public.msg_blobs b where b.owner = v_uid and b.created_at > now() - interval '1 hour') >= 60 then return false; end if;
  delete from public.msg_blobs b where b.created_at < now() - interval '31 days'; -- everyone's old rows (indexed)
  insert into public.msg_blobs (id, owner, readers, size) values (p_blob, v_uid, p_readers, p_size)
    on conflict (id) do nothing;
  get diagnostics v_n = row_count;
  return v_n = 1;
end;
$$;
revoke all on function public.msg_blob_claim(uuid, integer, uuid[]) from public, anon;
grant execute on function public.msg_blob_claim(uuid, integer, uuid[]) to authenticated;

-- May the caller download this blob? (sender or a named reader, within 30 days)
create or replace function public.msg_blob_readable(p_blob uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select public.session_meets_mfa()) and exists (
    select 1 from public.msg_blobs b
    where b.id = p_blob and b.created_at > now() - interval '30 days'
      and ((select auth.uid()) = b.owner or (select auth.uid()) = any (b.readers)));
$$;
revoke all on function public.msg_blob_readable(uuid) from public, anon;
grant execute on function public.msg_blob_readable(uuid) to authenticated;

-- May the caller delete this blob? (only its sender)
create or replace function public.msg_blob_deletable(p_blob uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select public.session_meets_mfa()) and exists (
    select 1 from public.msg_blobs b where b.id = p_blob and b.owner = (select auth.uid()));
$$;
revoke all on function public.msg_blob_deletable(uuid) from public, anon;
grant execute on function public.msg_blob_deletable(uuid) to authenticated;

-- The daily prune (cron, 2026-10-30-messaging.sql) also clears old photo rows, so the
-- table never keeps who-sent-what-to-whom beyond the blobs' life.
create or replace function public.msg_prune()
returns void
language sql security definer set search_path = ''
as $$
  delete from public.msg_inbox where created_at < now() - interval '30 days';
  delete from public.msg_prekeys p using public.msg_devices d where d.device_id = p.device_id and d.revoked_at is not null;
  delete from public.msg_blobs where created_at < now() - interval '31 days';
$$;
