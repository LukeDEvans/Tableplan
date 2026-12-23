-- A slim record of the News stories each person read (owner, 2026-12-13):
-- id, date, address and headline only, kept for good, so "you read this on …"
-- works long after the story itself is pruned from news_articles (~5 days).
-- Service role only (no client policies); the MFA policy per CLAUDE.md.
-- Applied 2026-12-13 through execute_sql.
create table if not exists public.news_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  story_id text not null,
  read_at timestamptz not null default now(),
  url text,
  title text,
  primary key (user_id, story_id)
);
alter table public.news_reads enable row level security;
grant select, insert, update, delete on public.news_reads to service_role;
revoke all on public.news_reads from anon, authenticated;
create policy require_mfa_when_enrolled on public.news_reads as restrictive for all to authenticated
  using ((select public.session_meets_mfa())) with check ((select public.session_meets_mfa()));
insert into public.news_reads (user_id, story_id, read_at, url, title)
  select user_id, id, read_at, left(url, 1000), left(title, 300) from public.news_articles where read_at is not null
  on conflict do nothing;
