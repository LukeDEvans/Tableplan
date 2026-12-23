-- Liv's improvement log (AI_ASSISTANT_DESIGN.md; the owner, 2026-12-03: "have the Liv
-- assistant keep a log of improvements that should be made to the app (and/or
-- its training) that can be fed to a coding assistant").
--
-- Liv adds a row (her log_improvement tool, applied by the signed-in app) when
-- something clearly went wrong or the person asks her to note something. Coding
-- assistants read it and mark items done through liv-mcp (service role).
-- Decided defaults: anyone signed in can add; only the app owner sees the list;
-- assistants can mark done but not delete (only the owner deletes, in Settings).
--
-- Additive only.

create table if not exists public.assistant_improvements (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reporter uuid default auth.uid() references auth.users(id) on delete set null,
  source text not null check (source in ('auto', 'asked', 'assistant')),
  kind text not null check (kind in ('bug', 'feature', 'instructions', 'eval')),
  summary text not null check (char_length(summary) between 3 and 300),
  detail text check (detail is null or char_length(detail) <= 2000),
  priority smallint not null default 2 check (priority between 1 and 3),
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  done_at timestamptz,
  done_note text check (done_note is null or char_length(done_note) <= 1000)
);

create index if not exists assistant_improvements_status on public.assistant_improvements (status, priority, created_at);

-- A runaway loop can't flood the log: at most 50 rows per person per day.
create or replace function public.assistant_improvements_rate_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.reporter is not null and (
    select count(*) from public.assistant_improvements i
    where i.reporter = new.reporter and i.created_at > now() - interval '1 day'
  ) >= 50 then
    raise exception 'improvement log limit reached for today' using errcode = '54000';
  end if;
  return new;
end;
$$;

create trigger assistant_improvements_rate_limit
  before insert on public.assistant_improvements
  for each row execute function public.assistant_improvements_rate_limit();

alter table public.assistant_improvements enable row level security;

create policy assistant_improvements_add on public.assistant_improvements
  for insert to authenticated
  with check (reporter = (select auth.uid()) and status = 'open' and done_at is null and done_note is null);

create policy assistant_improvements_owner_read on public.assistant_improvements
  for select to authenticated using ((select public.live_is_app_owner()));

create policy assistant_improvements_owner_update on public.assistant_improvements
  for update to authenticated using ((select public.live_is_app_owner())) with check ((select public.live_is_app_owner()));

create policy assistant_improvements_owner_delete on public.assistant_improvements
  for delete to authenticated using ((select public.live_is_app_owner()));

create policy require_mfa_when_enrolled on public.assistant_improvements as restrictive
  for all to authenticated
  using ((select public.session_meets_mfa()))
  with check ((select public.session_meets_mfa()));

grant select, delete on public.assistant_improvements to authenticated;
grant all on public.assistant_improvements to service_role;

-- Supabase's default privileges grant every table column to authenticated; take the
-- table-wide insert/update back so only the column grants below apply.
revoke insert, update, truncate, references, trigger on public.assistant_improvements from authenticated;
revoke all on public.assistant_improvements from anon;
revoke all on function public.assistant_improvements_rate_limit() from public, anon, authenticated;

grant insert (source, kind, summary, detail) on public.assistant_improvements to authenticated;
grant update (priority, status) on public.assistant_improvements to authenticated;
