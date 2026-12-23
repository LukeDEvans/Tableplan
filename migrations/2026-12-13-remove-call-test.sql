-- Remove Call Test (owner, 2026-12-13): the throwaway WebRTC check is gone from the app,
-- so the two realtime policies migrations/2026-11-29-call-test.sql added go too.
-- Applied 2026-12-13 through execute_sql (the owner approved the prompt).
drop policy if exists "calltest: members receive" on realtime.messages;
drop policy if exists "calltest: members send" on realtime.messages;
