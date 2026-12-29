create table public.account_tutorial_completions (
    user_id uuid primary key references auth.users(id) on delete cascade,
    completed_at timestamptz not null default now()
);

alter table public.account_tutorial_completions enable row level security;
revoke all on public.account_tutorial_completions from public, anon, authenticated;
grant select, insert on public.account_tutorial_completions to service_role;
