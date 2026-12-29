-- 013_places.sql — topônimos históricos e atuais.
--
-- O CAOP2025 só conhece a divisão atual (pós-2013). Os registros paroquiais
-- referem-se a lugares que já não existem como divisão oficial (freguesias
-- extintas, aldeias anexadas). A tabela `places` modela os dois mundos:
--
--   - unidades atuais entram como seed (kind *_atual, códigos CAOP próprios);
--   - lugares históricos são cadastrados manualmente com parent_id
--     (aldeia → freguesia histórica) e os códigos CAOP da unidade atual que
--     os contém (freguesia/concelho/distrito_code);
--   - valid_from/valid_to registram o período de vigência do nome/divisão,
--     para estudo de topónimos e relevância temporal dos documentos.

create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'lugar',
  parent_id uuid references public.places(id) on delete set null,
  freguesia_code text,
  concelho_code text,
  distrito_code text,
  aliases text[] not null default '{}',
  valid_from date,
  valid_to date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists places_parent_idx on public.places (parent_id);
create index if not exists places_name_idx on public.places (name);
create index if not exists places_freguesia_code_idx on public.places (freguesia_code);

alter table public.collections
  add column if not exists place_id uuid references public.places(id) on delete set null;

create index if not exists collections_place_idx on public.collections (place_id);
