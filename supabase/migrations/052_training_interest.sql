-- Candidaturas de voluntários (formulário da landing), antes em SQLite local.
-- Hospedagem sem disco persistente (Vercel) exige guardar no Supabase.
-- Aplicar manualmente no SQL Editor. Os dados existentes são copiados por
-- scripts/migrate_training_interest.py (não ficam versionados no Git).
begin;

create table if not exists public.training_interest (
  email text primary key check (length(email) <= 254 and email = lower(email)),
  name text not null check (length(name) between 2 and 120),
  experience text not null default '' check (length(experience) <= 800),
  submitted_at timestamptz not null default now(),
  consented_at timestamptz
);
create index if not exists training_interest_submitted_idx
  on public.training_interest (submitted_at desc, email);

-- Dados pessoais: somente a API (service_role) lê e grava.
alter table public.training_interest enable row level security;
revoke all on public.training_interest from public, anon, authenticated;
grant select, insert on public.training_interest to service_role;

comment on table public.training_interest is
  'Candidaturas de voluntários para treinar a IA, com data do consentimento ao aviso de privacidade.';
notify pgrst, 'reload schema';
commit;
