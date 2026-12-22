-- Document in the Business view (owner, 2026-12-05): a business space's members may
-- use Document with the space's id as the scope, the way a household's members use
-- the household's id. Nothing else changes: a household scope still needs household
-- membership, Personal still needs to be the person, and a business member who isn't
-- in the household still can't see the household's papers.
--
-- doc_scope_allows is behind doc_can_access, which row security on every doc_ table,
-- the doc-storage function and the realtime policies already ask, so this one
-- function is the whole change. The Business page offers only everyday documents
-- (no Safe yet: the Safe's device grants are made for household members).

create or replace function public.doc_scope_allows(p_scope text, p_user uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_user is not null and (
    p_scope = 'u-' || p_user::text
    or exists (select 1 from public.live_group_members m where m.user_id = p_user and m.group_id::text = p_scope)
    or exists (select 1 from public.live_space_members s where s.user_id = p_user and s.space_id::text = p_scope)
  );
$$;
revoke all on function public.doc_scope_allows(text, uuid) from public, anon, authenticated;
grant execute on function public.doc_scope_allows(text, uuid) to service_role;
