-- ORG-01: nomes oficiais, históricos, alternativos, arquivísticos e oragos.
-- Nome principal permanece em places.name; esta tabela documenta outras formas
-- sem colapsar entidades distintas que tenham nomes semelhantes.
begin;

create table if not exists public.place_name_variants (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  name_type text not null check (name_type in (
    'official_name', 'historical_name', 'alternative_name', 'archive_name', 'orago'
  )),
  valid_from date,
  valid_to date,
  source_reference text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create unique index if not exists place_name_variants_identity_uq
  on public.place_name_variants
    (place_id, lower(name), name_type, coalesce(valid_from, date '0001-01-01'));
create index if not exists place_name_variants_place_idx
  on public.place_name_variants (place_id, name_type, valid_from, valid_to);
create index if not exists place_name_variants_name_idx
  on public.place_name_variants (lower(name));

alter table public.place_name_variants enable row level security;
revoke all on public.place_name_variants from public, anon, authenticated;
grant select, insert, update, delete on public.place_name_variants to service_role;

-- Regista a designação oficial e o orago em campos separados. O decreto cria
-- a freguesia em 1960; o portal DGAL ainda a lista como unidade atual.
insert into public.place_name_variants
  (place_id, name, name_type, valid_from, source_reference, notes)
select id, 'Santo António de Monforte', 'official_name', date '1960-12-29',
       'Decreto-Lei n.º 43447/1960 — https://diariodarepublica.pt/dr/detalhe/decreto-lei/43447-1960-479918',
       'Nome da freguesia criada no concelho de Chaves; sede na povoação de Curral das Vacas. A data é a publicação do decreto.'
from public.places
where name = 'Santo António de Monforte' and kind = 'freguesia_atual'
  and freguesia_code = '170330'
on conflict do nothing;

insert into public.place_name_variants
  (place_id, name, name_type, source_reference, notes)
select id, 'Santo António', 'orago',
       'DGLAB, código CHV30 — https://tombo.pt/f/chv30',
       'Orago indicado pelo inventário, não nome alternativo da unidade administrativa. O inventário regista ainda uma nota proposta pelo ADVRL em junho de 2005 sobre a relação com Curral de Vacas; essa nota, isoladamente, não fixa uma data de extinção legal.'
from public.places
where name = 'Santo António de Monforte' and kind = 'freguesia_atual'
  and freguesia_code = '170330'
on conflict do nothing;

commit;
