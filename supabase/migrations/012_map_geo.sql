-- 012_map_geo.sql — códigos geográficos oficiais (CAOP) nas coleções.
-- O mapa (/map) agrega o progresso por freguesia/concelho/distrito usando
-- estes códigos; os campos de texto (parish/municipality/district) continuam
-- existindo para exibição.
alter table public.collections
  add column if not exists freguesia_code text,
  add column if not exists concelho_code text,
  add column if not exists distrito_code text;

create index if not exists collections_freguesia_code_idx
  on public.collections (freguesia_code);
create index if not exists collections_concelho_code_idx
  on public.collections (concelho_code);
create index if not exists collections_distrito_code_idx
  on public.collections (distrito_code);
