-- Photos in Household (PHOTOS_DESIGN.md §19, step 4). Additive only; re-runnable.
--
-- Moving a photo between Personal and Household was already allowed by the
-- "change mine" policy (it needs access to both scopes). Two things were missing:
--
-- 1. Who removed a photo. A person may remove someone else's photo from Household,
--    but that must never delete the original on its owner's phone (owner,
--    2026-12-13). deleted_by records who set deleted_at (null when the phone's own
--    sync marked it gone); the phone only carries out deletes its owner chose.
--
-- 2. A trail of moves. Devices pull a library's changes by scope, so a photo moved
--    out of a scope would otherwise stay in that scope's copy on other devices.
--    photo_moves keeps (photo, scope it left, when) for 90 days, readable by people
--    who can open the scope it left; a device more than 80 days behind pulls the
--    library afresh (photos/library.js).

alter table public.photo_items add column if not exists deleted_by uuid references auth.users (id) on delete set null;

create or replace function public.photo_deleted_by()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.deleted_at is null then
    new.deleted_by := null;
  elsif old.deleted_at is null then
    new.deleted_by := auth.uid();
  else
    new.deleted_by := old.deleted_by;
  end if;
  return new;
end $$;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'photo_items_deleted_by' and tgrelid = 'public.photo_items'::regclass) then
    create trigger photo_items_deleted_by before update on public.photo_items for each row execute function public.photo_deleted_by();
  end if;
end $$;

create table if not exists public.photo_moves (
  id          bigint generated always as identity primary key,
  photo_id    uuid not null,
  from_scope  text not null check (from_scope ~ '^[A-Za-z0-9_-]{1,64}$'),
  moved_at    timestamptz not null default now()
);
create index if not exists photo_moves_scope_at on public.photo_moves (from_scope, moved_at);
create index if not exists photo_moves_at on public.photo_moves (moved_at);
alter table public.photo_moves enable row level security;
revoke all on table public.photo_moves from anon, authenticated;
grant select on table public.photo_moves to authenticated;
grant all on table public.photo_moves to service_role;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'photo_moves' and policyname = 'photo moves: read where it left') then
    create policy "photo moves: read where it left" on public.photo_moves for select to authenticated
      using ((select public.doc_can_access(from_scope)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'photo_moves' and policyname = 'require_mfa_when_enrolled') then
    create policy require_mfa_when_enrolled on public.photo_moves as restrictive for all to authenticated
      using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
  end if;
end $$;

create or replace function public.photo_scope_moved()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.scope is distinct from old.scope then
    insert into public.photo_moves (photo_id, from_scope) values (new.id, old.scope);
    delete from public.photo_moves where moved_at < now() - interval '90 days';
  end if;
  return new;
end $$;
revoke all on function public.photo_scope_moved() from public, anon, authenticated;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'photo_items_moved' and tgrelid = 'public.photo_items'::regclass) then
    create trigger photo_items_moved after update of scope on public.photo_items for each row execute function public.photo_scope_moved();
  end if;
end $$;
