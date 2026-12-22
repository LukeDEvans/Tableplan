-- Call Test (Settings › Beta; messaging/call-test.js) — CALLS_DESIGN.md §3, step 0.
--
-- A throwaway WebRTC call check uses Supabase Realtime *private* broadcast channels
-- named 'calltest:<scope>:<room>'. These policies on realtime.messages let only people
-- who may open that scope (doc_can_access: the household's members, or just me for
-- 'u-<my id>') join, send or receive on it. No table; nothing is stored.
--
-- Additive only: no DROP. Remove both policies when the real calls build replaces the
-- test (owner, in the SQL editor):
--   drop policy "calltest: members receive" on realtime.messages;
--   drop policy "calltest: members send" on realtime.messages;

do $$
declare p record;
begin
  for p in select * from (values
    ('calltest: members receive', $q$for select to authenticated using (realtime.topic() ~ '^calltest:[A-Za-z0-9_-]{1,64}:[a-z0-9-]{1,32}$' and (select public.doc_can_access(split_part(realtime.topic(), ':', 2))))$q$),
    ('calltest: members send', $q$for insert to authenticated with check (realtime.topic() ~ '^calltest:[A-Za-z0-9_-]{1,64}:[a-z0-9-]{1,32}$' and (select public.doc_can_access(split_part(realtime.topic(), ':', 2))))$q$)
  ) as t(name, body) loop
    if not exists (select 1 from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = p.name) then
      execute format('create policy %I on realtime.messages %s', p.name, p.body);
    end if;
  end loop;
end $$;
