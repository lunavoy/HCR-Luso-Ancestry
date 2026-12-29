-- ORG-01: hierarquia territorial e relações administrativas por vigência.
-- Migração aditiva; aplicar manualmente no SQL Editor do Supabase.
begin;

alter table public.places
  add column if not exists administrative_status text not null default 'unknown';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_administrative_status_check'
      and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_administrative_status_check
      check (administrative_status in ('active','extinct','historical','unknown'));
  end if;
end $$;

update public.places
set administrative_status = case
  when kind in ('regiao_atual','distrito_atual','concelho_atual','freguesia_atual') then 'active'
  when kind in ('distrito','concelho','freguesia') and valid_to is not null then 'extinct'
  when kind in ('distrito','concelho','freguesia') then 'historical'
  else administrative_status
end;

-- O cadastro existente já identifica Alvarelhos como extinta em 2013 e a
-- freguesia sucessora oficial como Tinhela e Alvarelhos (CAOP/Lei 11-A/2013).
update public.places
set valid_to = date '2013-01-28', administrative_status = 'extinct',
    notes = coalesce(notes, 'Freguesia histórica extinta em 2013; incorporada na freguesia Tinhela e Alvarelhos.'),
    updated_at = now()
where kind = 'freguesia' and name = 'Alvarelhos'
  and freguesia_code = '171235' and valid_to is null;

create table if not exists public.place_relationships (
  id uuid primary key default gen_random_uuid(),
  subject_place_id uuid not null references public.places(id) on delete cascade,
  target_place_id uuid not null references public.places(id) on delete cascade,
  relationship_type text not null check (relationship_type in (
    'administrative_parent', 'ecclesiastical_parish', 'administrative_successor'
  )),
  valid_from_year smallint,
  valid_to_year smallint,
  source_reference text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (subject_place_id <> target_place_id),
  check (valid_to_year is null or valid_from_year is null or valid_to_year >= valid_from_year)
);

create unique index if not exists place_relationships_identity_uq
  on public.place_relationships
    (subject_place_id, target_place_id, relationship_type, coalesce(valid_from_year, 0));
create index if not exists place_relationships_subject_period_idx
  on public.place_relationships (subject_place_id, relationship_type, valid_from_year, valid_to_year);
create index if not exists place_relationships_target_idx
  on public.place_relationships (target_place_id, relationship_type);

alter table public.place_relationships enable row level security;
revoke all on public.place_relationships from public, anon, authenticated;
grant select, insert, update, delete on public.place_relationships to service_role;

create or replace function public.validate_place_relationship()
returns trigger language plpgsql set search_path = '' as $$
declare
  subject_kind text;
  target_kind text;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.subject_place_id::text || ':' || new.relationship_type, 0));
  select kind into subject_kind from public.places where id = new.subject_place_id;
  select kind into target_kind from public.places where id = new.target_place_id;
  if subject_kind is null or target_kind is null then
    raise exception using errcode='23503', message='Unknown place in relationship';
  end if;

  if new.relationship_type = 'administrative_parent' and not (
       (subject_kind in ('freguesia','freguesia_atual') and target_kind in ('concelho','concelho_atual'))
    or (subject_kind in ('concelho','concelho_atual') and target_kind in ('distrito','distrito_atual','regiao_atual'))
    or (subject_kind in ('aldeia','lugar') and target_kind in ('freguesia','freguesia_atual'))
  ) then
    raise exception using errcode='23514', message='Invalid administrative hierarchy level';
  end if;
  if new.relationship_type = 'ecclesiastical_parish' and not (
    subject_kind in ('freguesia','freguesia_atual') and target_kind = 'paroquia'
  ) then
    raise exception using errcode='23514', message='A parish link must connect a freguesia to a paroquia';
  end if;
  if new.relationship_type = 'administrative_successor' and not (
    subject_kind in ('freguesia','concelho','distrito')
    and target_kind in ('freguesia_atual','concelho_atual','distrito_atual')
  ) then
    raise exception using errcode='23514', message='A historical unit must point to a current successor';
  end if;

  -- Null start means the boundary is not known. It is excluded from overlap
  -- claims; dated periods are protected against concurrent conflicting links.
  if new.relationship_type <> 'administrative_successor' and new.valid_from_year is not null
     and exists (
       select 1 from public.place_relationships existing
       where existing.subject_place_id = new.subject_place_id
         and existing.relationship_type = new.relationship_type
         and existing.id <> new.id
         and existing.valid_from_year is not null
         and int4range(existing.valid_from_year,
                       coalesce(existing.valid_to_year, 9999)::int + 1, '[)')
             && int4range(new.valid_from_year,
                          coalesce(new.valid_to_year, 9999)::int + 1, '[)')
     ) then
    raise exception using errcode='23P01', message='Overlapping relationship period';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists place_relationships_validate on public.place_relationships;
create trigger place_relationships_validate
  before insert or update on public.place_relationships
  for each row execute function public.validate_place_relationship();

-- Importa o retrato CAOP existente sem inventar início de vigência. As datas
-- das entidades atuais só preenchem o início da relação quando já são conhecidas.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   source_reference, notes)
select child.id, parent.id, 'administrative_parent',
       extract(year from child.valid_from)::smallint,
       'CAOP2025',
       case when child.valid_from is null
         then 'Hierarquia atual importada do CAOP; início do vínculo não apurado.'
         else 'Hierarquia atual importada do CAOP; início conforme vigência cadastrada.' end
from public.places child
join public.places parent on parent.id = child.parent_id
where (child.kind = 'concelho_atual' and parent.kind in ('distrito_atual','regiao_atual'))
   or (child.kind = 'freguesia_atual' and parent.kind = 'concelho_atual')
on conflict do nothing;

-- Relações sucessoras já declaradas no cadastro histórico e no exemplo Tinhela.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   source_reference, notes)
select old.id, current.id, 'administrative_successor', 2013,
       'CAOP2025 / Lei n.º 11-A/2013',
       'União administrativa de 2013; freguesia histórica permanece como entidade distinta.'
from public.places old
join public.places current on current.kind = 'freguesia_atual'
  and current.freguesia_code = '171235' and current.name = 'Tinhela e Alvarelhos'
where old.kind = 'freguesia' and old.name in ('Tinhela','Alvarelhos')
  and old.freguesia_code = '171235'
on conflict do nothing;

-- Regista a referência histórica fornecida para o exemplo como fotografia do
-- ano de 1850, sem extrapolar a pertença para os anos vizinhos.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1850, 1850,
       'Indicação histórica fornecida no levantamento ORG-01',
       'Pertencimento documentado no exemplo para 1850; não inferir continuidade antes/depois sem fonte.'
from public.places subject
join public.places target on target.name = 'Valpaços' and target.kind = 'concelho_atual'
where subject.name = 'Tinhela' and subject.kind = 'freguesia'
  and subject.freguesia_code = '171235'
on conflict do nothing;

-- Registra o vínculo Valpaços → distrito de Bragança como fotografia de 1850.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1850, 1850,
       'Indicação histórica fornecida no levantamento ORG-01',
       'Pertencimento documentado no exemplo para 1850; a data da alteração para Vila Real permanece por apurar.'
from public.places subject
join public.places target on target.name = 'Bragança' and target.kind = 'distrito_atual'
where subject.name = 'Valpaços' and subject.kind = 'concelho_atual'
on conflict do nothing;

commit;

