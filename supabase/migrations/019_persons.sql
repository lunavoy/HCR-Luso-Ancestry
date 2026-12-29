-- 019_persons.sql — pessoas como entidades de primeira classe.
--
-- persons: identidade deduplicada da pessoa (resolução de entidades).
-- record_persons.person_id passa a ter FK real — a menção no assento
-- aponta para a pessoa. name continua sendo a forma literal do manuscrito.
--
-- birth_date/death_date: datas vitais. death_date null = vivo ou
-- presumido vivo (regra dos ~100 anos é aplicada na consulta, não aqui).
-- birth_place/birth_place_id: mesmo padrão parish/parish_id —
-- texto bruto + lugar resolvido em places.

create table if not exists public.persons (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  birth_date date,
  death_date date,
  birth_place text,
  birth_place_id uuid references public.places(id),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists persons_name_idx on public.persons (name);

-- FK real: a menção (record_persons) agora aponta para a pessoa.
alter table public.record_persons
  add constraint record_persons_person_fk
  foreign key (person_id) references public.persons(id);
