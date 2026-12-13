-- 2026-12-12 — Storage use counts the word processor's version snapshots too
-- (ISSUES: "editor parts aren't counted in storage use"). Same functions, same access
-- check; only the sum grows. Images inside documents still aren't counted (no size row).
create or replace function public.doc_usage(p_scope text)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when public.doc_can_access(p_scope)
    then (coalesce((select sum(size) from public.doc_files where scope = p_scope), 0)
        + coalesce((select sum(size) from public.doc_sversions where scope = p_scope), 0))::bigint
    else null end;
$$;

create or replace function public.doc_usage_all(p_scope text)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when public.doc_can_access(p_scope)
    then (coalesce((select sum(size) from public.doc_files where scope = p_scope), 0)
        + coalesce((select sum(size) from public.doc_pfiles where scope = p_scope), 0)
        + coalesce((select sum(size) from public.doc_sversions where scope = p_scope), 0)
        + coalesce((select sum(size) from public.doc_pversions where scope = p_scope), 0))::bigint
    else null end;
$$;
