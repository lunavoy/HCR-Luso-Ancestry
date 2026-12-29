-- Perfil do colaborador.
--
-- Campos públicos para outros colaboradores (via backend): nome de exibição,
-- @identificador, bio e foto. Campos privados, só para o próprio titular:
-- localidade e preferências. O e-mail continua apenas em auth.users.
--
-- A tabela não tem permissões para anon/authenticated: só o backend
-- (service_role) lê e grava, e é ele quem decide o que cada pessoa vê.
-- A foto é guardada já recortada em 500 × 500 px e recodificada em WebP pelo
-- servidor (sem metadados EXIF/GPS), em base64.

create table if not exists public.workspace_profiles (
    user_id uuid primary key references auth.users(id) on delete cascade,
    handle text not null unique
        check (handle ~ '^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$'),
    display_name text not null check (length(btrim(display_name)) between 1 and 80),
    bio text not null default '' check (length(bio) <= 500),
    location text not null default '' check (length(location) <= 120),
    avatar_webp text check (avatar_webp is null or length(avatar_webp) <= 400000),
    avatar_updated_at timestamptz,
    notify_progress boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.workspace_profiles enable row level security;
revoke all on public.workspace_profiles from public, anon, authenticated;
grant select, insert, update, delete on public.workspace_profiles to service_role;

comment on table public.workspace_profiles is
    'Perfil do colaborador. Públicos (via backend): display_name, handle, bio, avatar. Privados: location, notify_progress. E-mail fica só em auth.users.';
comment on column public.workspace_profiles.location is 'Privado: visível apenas para o titular.';
