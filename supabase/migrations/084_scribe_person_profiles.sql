-- Um padre ou escriba é uma pessoa. A identidade documental permanece em scribes.
alter table public.scribes
  add column if not exists person_id uuid references public.persons(id) on delete set null;
create unique index if not exists scribes_person_id_unique
  on public.scribes(person_id) where person_id is not null;
create index if not exists record_persons_scribe_person_idx
  on public.record_persons(person_id, record_id) where role = 'scribe';

-- A chave explícita permite atribuir o celebrante mesmo quando o nome varia.
alter table public.records
  add column if not exists scribe_id uuid references public.scribes(id) on delete set null;
create index if not exists records_scribe_id_idx on public.records(scribe_id);
