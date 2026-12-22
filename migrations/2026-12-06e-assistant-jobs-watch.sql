-- Standing jobs that watch a calendar (AI_ASSISTANT_DESIGN.md #28, "when Partner Work
-- changes"): the runner's last look at the calendar's coming weeks, to compare the
-- next look with. Written by the service only (no update grant to the app).
-- Applied 2026-12-06 via execute_sql.
alter table public.assistant_jobs add column if not exists watch_state jsonb check (watch_state is null or octet_length(watch_state::text) <= 200000);

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206180000', 'assistant_jobs_watch', array['assistant_jobs.watch_state (last look at a watched calendar, #28 event jobs) — server-only'], 'claude')
on conflict do nothing;
