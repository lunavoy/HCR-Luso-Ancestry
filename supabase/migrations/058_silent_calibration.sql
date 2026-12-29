-- Calibragem silenciosa: a pessoa corrige linhas que a administração já
-- corrigiu (gabarito, peso 10) e o app mede o acerto caractere a caractere.
-- Nada aqui altera line_transcriptions nem votos: não entra no treino.
-- Uma tentativa por pessoa e linha (a primeira conta).
-- Aplicar manualmente no SQL Editor.
begin;

create table if not exists public.calibration_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  user_level text not null check (user_level in ('videira', 'cacho', 'vinho')),
  line_id uuid not null references public.lines(id) on delete cascade,
  region_id uuid references public.regions(id) on delete set null,
  page_id uuid references public.images(id) on delete set null,
  gold_transcription_id uuid references public.line_transcriptions(id) on delete set null,
  gold_text text not null,
  seed_text text,
  typed_text text not null check (length(typed_text) <= 2000),
  correct_chars integer not null check (correct_chars >= 0),
  compared_chars integer not null check (compared_chars >= 0),
  accuracy numeric(5, 4) not null check (accuracy between 0 and 1),
  error_kinds jsonb not null default '{}'::jsonb,
  ops jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, line_id)
);

create index if not exists calibration_attempts_user_idx on public.calibration_attempts (user_id, created_at);
create index if not exists calibration_attempts_region_idx on public.calibration_attempts (region_id);

alter table public.calibration_attempts enable row level security;
-- Sem políticas: só o backend (service role) lê e grava.

comment on table public.calibration_attempts is
  'Calibragem silenciosa: tentativa de uma pessoa numa linha com gabarito da administração; acerto por caractere.';

notify pgrst, 'reload schema';
commit;
