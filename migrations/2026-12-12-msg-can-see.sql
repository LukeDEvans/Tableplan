-- 2026-12-12 — Messaging: a member can read the identity and devices of anyone they
-- share a conversation with, not only their household / business contacts, so a group
-- mixing Household and Business people fans out to everyone (ISSUES: "a group mixing
-- household and business people can't fully fan out"). Who may be ADDED to a
-- conversation is unchanged (msg_can_contact). Additive: a second permissive SELECT
-- policy on each table; the restrictive MFA policy still applies.

create or replace function public.msg_can_see(p_other uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$ select (select public.msg_can_contact(p_other)) or ((select public.session_meets_mfa()) and exists (
    select 1 from public.msg_conversation_members a
    join public.msg_conversation_members b on b.conversation_id = a.conversation_id
    where a.user_id = (select auth.uid()) and b.user_id = p_other)) $$;
revoke all on function public.msg_can_see(uuid) from public, anon;
grant execute on function public.msg_can_see(uuid) to authenticated;

create policy "msg identities: read conversation members" on public.msg_identities
  for select to authenticated using ((select public.msg_can_see(user_id)));
create policy "msg devices: read conversation members" on public.msg_devices
  for select to authenticated using ((select public.msg_can_see(user_id)));
