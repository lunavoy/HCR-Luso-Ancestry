create table public.workspace_changes (
    id bigint generated always as identity primary key,
    user_id uuid not null,
    page_id uuid not null,
    created_at timestamptz not null default now(),
    changes jsonb not null
);

create index workspace_changes_user_id_idx on public.workspace_changes (user_id, id desc);
alter table public.workspace_changes enable row level security;
revoke all on public.workspace_changes from public, anon, authenticated;
grant select, insert on public.workspace_changes to service_role;

create function public.workspace_change_counts(account_ids uuid[])
returns table (user_id uuid, change_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
    select changes.user_id, sum(jsonb_array_length(changes.changes))
    from public.workspace_changes as changes
    where changes.user_id = any(account_ids)
    group by changes.user_id
$$;

revoke all on function public.workspace_change_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.workspace_change_counts(uuid[]) to service_role;
