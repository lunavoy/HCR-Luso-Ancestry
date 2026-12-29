-- USR-01: cadastro somente com convite válido.
--
-- O convite é emitido pela administração para um e-mail. O código só é
-- mostrado uma vez a quem o criou; aqui fica apenas o hash SHA-256.
-- O backend reivindica o convite com um único UPDATE condicional (não usado,
-- não revogado, não expirado, mesmo e-mail), o que impede o uso duplo mesmo
-- com pedidos simultâneos, e só então cria a conta pelo Auth Admin.
--
-- Depois de aplicar, desative em Supabase → Authentication → Sign In / Providers
-- → Email a opção «Allow new users to sign up». Sem isso, a chave pública ainda
-- permitiria criar contas diretamente pelo Supabase, sem convite.

create table if not exists public.workspace_invites (
    id uuid primary key default gen_random_uuid(),
    email text not null check (email = lower(btrim(email)) and position('@' in email) > 1),
    code_hash text not null unique check (length(code_hash) = 64),
    created_by uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_by uuid references auth.users(id) on delete set null,
    used_at timestamptz,
    revoked_at timestamptz,
    check (expires_at > created_at)
);

create index if not exists workspace_invites_email_idx on public.workspace_invites (email);
create index if not exists workspace_invites_created_idx on public.workspace_invites (created_at desc);

alter table public.workspace_invites enable row level security;
revoke all on public.workspace_invites from public, anon, authenticated;
grant select, insert, update on public.workspace_invites to service_role;

comment on table public.workspace_invites is
    'USR-01: convites de cadastro por e-mail. Guarda só o hash do código; uso único, revogável e com validade.';
