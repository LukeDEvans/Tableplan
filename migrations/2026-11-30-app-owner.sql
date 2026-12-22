-- App owner (owner, 2026-11-30). Until now "admin" meant any household admin:
-- with more households (his brothers, his mom), each household's admin would
-- have seen every user's email (Settings › Users / Households) and could change
-- Global Pages. The app owner is a separate, server-held list; only owners get
-- Admin tools, Global Pages and managing other households.
--
-- Additive only (no DROP): the old "admins can update app config" policy stays,
-- and a RESTRICTIVE policy narrows it to owners. Safe to run before the app
-- update: the app keeps today's behaviour until it can read this table.

create table if not exists public.live_app_owners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.live_app_owners enable row level security;

-- An owner can see their own row (the app checks "am I an owner?"); no one can
-- write it from the app — rows are added here or by the service role.
create policy "owners can see their own row" on public.live_app_owners
  for select to authenticated using (user_id = auth.uid());
create policy require_mfa_when_enrolled on public.live_app_owners as restrictive
  for all to authenticated using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
grant select on public.live_app_owners to authenticated;
grant select, insert, update, delete on public.live_app_owners to service_role;

create or replace function public.live_is_app_owner() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.live_app_owners where user_id = auth.uid())
$$;
grant execute on function public.live_is_app_owner() to authenticated;

-- Global Pages: only an owner may change it (narrows the household-admin policy).
create policy "only the app owner changes app config" on public.live_app_config as restrictive
  for update to authenticated using ((select public.live_is_app_owner())) with check ((select public.live_is_app_owner()));

-- The owner: the admin of the original household.
insert into public.live_app_owners (user_id)
  select user_id from public.live_group_members
  where group_id = '77777777-4c11-4b20-a1b4-777777777777' and role = 'admin'
  on conflict do nothing;

-- Invites can make someone a household's admin (new household for a family member).
alter table public.live_group_invites add column if not exists role text not null default 'member';
do $$ begin
  alter table public.live_group_invites add constraint live_group_invites_role_check check (role in ('member', 'admin'));
exception when duplicate_object then null; end $$;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261130120000', 'app_owner', array['live_app_owners + live_is_app_owner(); restrictive owner policy on live_app_config; live_group_invites.role'], 'claude')
on conflict do nothing;

-- Applied 2026-12-01 (Claude, at the owner's request). Also tightened afterwards:
-- only the service role writes owner rows (RLS already blocked app writes).
revoke insert, update, delete, truncate, references, trigger on public.live_app_owners from authenticated, anon;
revoke select on public.live_app_owners from anon;
revoke execute on function public.live_is_app_owner() from anon, public;
grant execute on function public.live_is_app_owner() to authenticated;
