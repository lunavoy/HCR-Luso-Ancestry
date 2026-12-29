-- 094_place_measures_boundaries.sql — perímetros/altitude CAOP + limites oficiais em base de dados.
--
-- Fonte: CAOP2025 (DGT) —Continente, Açores e Madeira.
--  - places.perimeter_km / altitude_max_m / altitude_min_m: medidas das
--    entidades administrativas (CSV "Áreas das freguesias, municípios,
--    distritos e país"). Freguesias só têm área (sem perímetro/altitude).
--  - place_boundaries: geometria oficial por código CAOP
--    (freguesia=DTMNFR 6 dígitos, concelho=DTMUN 4, distrito=DT 2),
--    geojson simplificado (~100 m), servido pela API quando necessário.
-- Aditiva; aplicar manualmente no SQL Editor do Supabase.
begin;

alter table public.places
  add column if not exists perimeter_km numeric,
  add column if not exists altitude_max_m numeric,
  add column if not exists altitude_min_m numeric;

create table if not exists public.place_boundaries (
  code text primary key,
  kind text not null check (kind in ('distrito','concelho','freguesia')),
  name text,
  distrito_code text,
  concelho_code text,
  geojson jsonb not null,
  source text not null default 'CAOP2025',
  updated_at timestamptz not null default now()
);

create index if not exists place_boundaries_kind_idx on public.place_boundaries (kind);
create index if not exists place_boundaries_concelho_idx on public.place_boundaries (concelho_code);

alter table public.place_boundaries enable row level security;
revoke all on public.place_boundaries from public, anon, authenticated;
grant select, insert, update, delete on public.place_boundaries to service_role;

commit;
