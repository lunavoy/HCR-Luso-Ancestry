-- Primeira missão da Videira: "Traga um antepassado para a vila".
-- docs/plano-jornada-videira.md. Aplicar manualmente no SQL Editor.
begin;

-- Data do evento como o banco entende (o texto original continua em event_datetime).
alter table public.record_content add column if not exists event_date date;
comment on column public.record_content.event_date is
  'Data do evento normalizada por uma pessoa (dia/mês/ano). event_datetime guarda o texto como está escrito.';

create table if not exists public.missions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  kind text not null default 'videira_baptism' check (kind in ('videira_baptism')),
  document_id uuid not null references public.documents(id) on delete cascade,
  page_id uuid not null references public.images(id) on delete cascade,
  region_id uuid not null references public.regions(id) on delete cascade,
  record_id uuid references public.records(id) on delete set null,
  person_id uuid references public.persons(id) on delete set null,
  step smallint not null default 1 check (step between 1 and 7),
  status text not null default 'active' check (status in ('active', 'done', 'abandoned')),
  counts jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

-- Cada registro é missão de uma pessoa só (enquanto ativa ou concluída).
create unique index if not exists missions_region_taken
  on public.missions (region_id) where status in ('active', 'done');
-- Uma missão ativa por voluntário.
create unique index if not exists missions_one_active
  on public.missions (user_id) where status = 'active';
create index if not exists missions_user_idx on public.missions (user_id, created_at desc);

alter table public.missions enable row level security;
revoke all on public.missions from public, anon, authenticated;
grant select, insert, update, delete on public.missions to service_role;

comment on table public.missions is
  'Missões guiadas da Videira: um batismo do contorno até a vila 3D.';
notify pgrst, 'reload schema';
commit;
