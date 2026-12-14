-- Calls (CALLS_DESIGN.md §2, §5). Additive only; re-runnable. No tables, nothing stored.
--
-- Two kinds of private Supabase Realtime broadcast channel:
--   'call:<conversation id>:<call id>' — a call's fast signals (offers, answers,
--      network candidates, hang-ups), each encrypted with that call's key, which only
--      the members' devices got (sealed by the Double Ratchet). Only members of the
--      conversation may join, send or receive.
--   'ring:<user id>' — "you have a call, check your inbox" pings to a person's open
--      browsers. Only that person receives; only people who can message them send. The
--      ping holds the conversation id and call id, nothing else.

create or replace function public.msg_call_topic_ok(p_topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select public.session_meets_mfa())
    and p_topic ~ '^call:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and exists (select 1 from public.msg_conversation_members m
                where m.conversation_id = split_part(p_topic, ':', 2)::uuid and m.user_id = (select auth.uid()));
$$;
revoke all on function public.msg_call_topic_ok(text) from public, anon;
grant execute on function public.msg_call_topic_ok(text) to authenticated;

create or replace function public.msg_ring_topic_ok(p_topic text, p_send boolean)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select public.session_meets_mfa())
    and p_topic ~ '^ring:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and case when p_send
      then (select public.msg_can_see(split_part(p_topic, ':', 2)::uuid))
      else split_part(p_topic, ':', 2)::uuid = (select auth.uid()) end;
$$;
revoke all on function public.msg_ring_topic_ok(text, boolean) from public, anon;
grant execute on function public.msg_ring_topic_ok(text, boolean) to authenticated;

do $$
declare p record;
begin
  for p in select * from (values
    ('calls: members receive', $q$for select to authenticated using (realtime.topic() like 'call:%' and (select public.msg_call_topic_ok(realtime.topic())))$q$),
    ('calls: members send', $q$for insert to authenticated with check (realtime.topic() like 'call:%' and (select public.msg_call_topic_ok(realtime.topic())))$q$),
    ('rings: owner receives', $q$for select to authenticated using (realtime.topic() like 'ring:%' and (select public.msg_ring_topic_ok(realtime.topic(), false)))$q$),
    ('rings: contacts send', $q$for insert to authenticated with check (realtime.topic() like 'ring:%' and (select public.msg_ring_topic_ok(realtime.topic(), true)))$q$)
  ) as t(name, body) loop
    if not exists (select 1 from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = p.name) then
      execute format('create policy %I on realtime.messages %s', p.name, p.body);
    end if;
  end loop;
end $$;
