-- Coleção = tipo + freguesia (sem datas); livro = período.
-- Nomes calculados pelo backend (core/collection_naming.py). Aplicar no SQL Editor.
begin;

alter table public.collections
  add column if not exists subtitle text not null default '' check (length(subtitle) <= 300),
  add column if not exists is_private boolean not null default false,
  add column if not exists title_locked boolean not null default false;

comment on column public.collections.subtitle is 'Paróquia como aparece no arquivo (ex.: Paróquia de Tinhela).';
comment on column public.collections.is_private is 'Coleção visível só para administradores.';
comment on column public.collections.title_locked is 'Título definido por um administrador; o backend não o recalcula.';

-- Uma coleção por tipo + freguesia. Falha (e desfaz tudo) se já houver duplicatas.
create unique index if not exists collections_type_place_uq
  on public.collections (book_type, place_id) where place_id is not null;

-- O período passa a ser o dos livros; a coleção não guarda datas.
update public.collections set start_date = null, end_date = null;

-- Nomes no padrão novo para as coleções existentes.
update public.collections c set
  title = 'Coleção de ' || case c.book_type when 'batismo' then 'Batismos'
    when 'casamento' then 'Casamentos' when 'obito' then 'Óbitos' else 'Registos' end
    || coalesce(' - ' || nullif(concat_ws(', ', nullif(c.parish, ''), nullif(c.municipality, ''), nullif(c.district, '')), ''), ''),
  subtitle = coalesce((select f.title from public.archival_funds f where f.place_id = c.place_id
    order by f.title limit 1), c.subtitle)
where not c.title_locked;

update public.documents d set title = case public.canonical_book_type(d.metadata->>'record_type')
    when 'batismo' then 'Batismos' when 'casamento' then 'Casamentos' when 'obito' then 'Óbitos' else 'Registos' end
  || ' de ' || case when (d.metadata->>'start_year') = (d.metadata->>'end_year') or d.metadata->>'end_year' is null
    then d.metadata->>'start_year' else (d.metadata->>'start_year') || '–' || (d.metadata->>'end_year') end
where d.metadata->>'start_year' is not null;

notify pgrst, 'reload schema';
commit;
