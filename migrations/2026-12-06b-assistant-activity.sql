-- Liv's Activity page (AI_ASSISTANT_DESIGN.md decision #33): everything Liv and the
-- person's connected assistants (Duet) changed for them, by day, with undo where
-- possible. assistant_changes stays server-only; this returns just the signed-in
-- person's own rows, never the undo payload, with who made each change.
-- Applied 2026-12-06 via execute_sql.

create or replace function public.assistant_my_changes(p_limit integer default 200)
returns table (id uuid, source text, tool text, summary text, undone_at timestamptz, created_at timestamptz, can_undo boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception 'sign in' using errcode = '42501'; end if;
  return query
    select c.id,
      case when c.key_id = '00000000-0000-4000-8000-0000000011a0'::uuid then 'Liv'
           else coalesce((select k.name from public.assistant_connector_keys k where k.id = c.key_id), 'Connected assistant') end,
      c.tool, c.summary, c.undone_at, c.created_at,
      (c.undone_at is null and c.undo is not null)
    from public.assistant_changes c
    where c.user_id = (select auth.uid())
    order by c.created_at desc
    limit least(greatest(coalesce(p_limit, 200), 1), 500);
end;
$$;
grant execute on function public.assistant_my_changes(integer) to authenticated;
-- Run separately:
revoke all on function public.assistant_my_changes(integer) from public, anon;

insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
values ('20261206070000', 'assistant_activity', array['assistant_my_changes(int): own rows of assistant_changes, no undo payload, with source'], 'claude')
on conflict do nothing;
