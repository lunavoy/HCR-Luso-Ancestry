-- Permite marcar registros como revistos (fila de revisão guiada).
alter table public.records
  add column if not exists is_verified boolean not null default false,
  add column if not exists verified_at timestamptz;
