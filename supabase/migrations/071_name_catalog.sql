begin;

-- O catálogo distingue prenomes de sobrenomes, mesmo quando a grafia coincide.
create table if not exists public.given_name_standards (
  key text primary key,
  name text not null check (length(btrim(name)) between 1 and 80)
);
create table if not exists public.surname_standards (
  key text primary key,
  name text not null check (length(btrim(name)) between 1 and 80)
);
alter table public.given_name_standards enable row level security;
alter table public.surname_standards enable row level security;
revoke all on public.given_name_standards, public.surname_standards from public, anon, authenticated;
grant select, insert, update on public.given_name_standards, public.surname_standards to service_role;

insert into public.given_name_standards (key, name)
select distinct on (standard_key) standard_key, standard_name
from public.person_name_variants where name_kind = 'given'
order by standard_key, (variant_key = standard_key) desc, variant_key
on conflict (key) do nothing;
insert into public.surname_standards (key, name)
select distinct on (standard_key) standard_key, standard_name
from public.person_name_variants where name_kind = 'surname'
order by standard_key, (variant_key = standard_key) desc, variant_key
on conflict (key) do nothing;

alter table public.person_name_variants
  add column given_standard_key text generated always as (case when name_kind = 'given' then standard_key end) stored
    references public.given_name_standards(key),
  add column surname_standard_key text generated always as (case when name_kind = 'surname' then standard_key end) stored
    references public.surname_standards(key);

-- standard_name permanece como compatibilidade de escrita para clientes antigos.
-- Consultas novas leem os nomes padronizados por referência.
create function public.link_name_standard() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.name_kind = 'given' then
    insert into public.given_name_standards(key, name) values (new.standard_key, new.standard_name)
    on conflict (key) do update set name = excluded.name
    where public.given_name_standards.name is distinct from excluded.name;
  elsif new.name_kind = 'surname' then
    insert into public.surname_standards(key, name) values (new.standard_key, new.standard_name)
    on conflict (key) do update set name = excluded.name
    where public.surname_standards.name is distinct from excluded.name;
  end if;
  return new;
end;
$$;
revoke all on function public.link_name_standard() from public, anon, authenticated;
grant execute on function public.link_name_standard() to service_role;
create trigger link_name_standard before insert or update of name_kind, standard_key, standard_name
on public.person_name_variants for each row execute function public.link_name_standard();

create view public.person_name_variant_catalog with (security_invoker = true) as
select variant.name_kind, variant.variant_key, variant.variant, variant.standard_key,
       coalesce(given.name, surname.name, variant.standard_name) as standard_name, variant.source_reference
from public.person_name_variants variant
left join public.given_name_standards given on given.key = variant.given_standard_key
left join public.surname_standards surname on surname.key = variant.surname_standard_key;
revoke all on public.person_name_variant_catalog from public, anon, authenticated;
grant select on public.person_name_variant_catalog to service_role;

insert into public.person_name_variants (name_kind, variant_key, variant, standard_key, standard_name, source_reference)
values
  ('given', 'maria', 'Maria', 'maria', 'Maria', 'Exemplo informado para o acervo'),
  ('given', 'roza', 'Roza', 'rosa', 'Rosa', 'Exemplo informado para o acervo'),
  ('given', 'amélia', 'Amélia', 'amelia', 'Amélia', 'Exemplo informado para o acervo'),
  ('given', 'antonio', 'Antonio', 'antonio', 'António', 'Grafia de referência em português para o acervo'),
  ('given', 'antônio', 'Antônio', 'antonio', 'António', 'Variante em português informada para o acervo'),
  ('given', 'luiza', 'Luiza', 'luisa', 'Luísa', 'Variante informada para o acervo'),
  ('given', 'luíza', 'Luíza', 'luisa', 'Luísa', 'Variante informada para o acervo'),
  ('given', 'manuel', 'Manuel', 'manoel', 'Manoel', 'Grafia de referência informada para o acervo'),
  ('surname', 'correa', 'Correa', 'correia', 'Correia', 'Variante informada para o acervo'),
  ('surname', 'corrêa', 'Corrêa', 'correia', 'Correia', 'Variante informada para o acervo'),
  ('surname', 'silva', 'Silva', 'silva', 'Silva', 'Exemplo informado para o acervo')
on conflict (name_kind, variant_key) do nothing;

update public.person_name_variants set variant = 'Luiza'
where name_kind = 'given' and variant_key = 'luiza' and variant = 'Luíza' and standard_key = 'luisa';
update public.person_name_variants
set standard_key = 'manoel', standard_name = 'Manoel',
    source_reference = left('Grafia padronizada informada para o acervo. Referência da variante: ' || source_reference, 300)
where name_kind = 'given' and variant_key = 'manoel' and standard_key = 'manuel';

alter table public.persons add column if not exists historical_name_override text
  check (historical_name_override is null or length(btrim(historical_name_override)) between 1 and 250);
create index if not exists record_persons_person_record_idx on public.record_persons(person_id, record_id);

create function public.person_name_key(value text) returns text
language sql immutable strict security invoker set search_path = '' as $$
  select regexp_replace(normalize(lower(value), NFD), U&'[\0300-\036F]', '', 'g');
$$;
revoke all on function public.person_name_key(text) from public, anon, authenticated;
grant execute on function public.person_name_key(text) to service_role;

create view public.person_name_segments with (security_invoker = true) as
with selected_names as (
  select p.id as person_id, coalesce(nullif(p.historical_name_override, ''), first_source.name, p.name) as historical_name
  from public.persons p
  left join lateral (
    select nullif(btrim(mention.name), '') as name
    from public.record_persons mention join public.records record on record.id = mention.record_id
    where mention.person_id = p.id and btrim(mention.name) <> ''
    order by (record.record_type = 'baptism' and mention.role = 'referred') desc,
             record.is_verified desc nulls last, mention.record_id, mention.id
    limit 1
  ) first_source on true
), names as (
  select person_id, regexp_replace(historical_name, '(?<=[[:alpha:]])_[[:space:]]*(?=[[:alpha:]])', '', 'g') as historical_name
  from selected_names
)
select names.person_id, names.historical_name, tokens.position, tokens.match[1] as written,
       coalesce(part.name_kind, automatic.kind) as name_kind,
       coalesce(variant.standard_name, automatic.standard_name, tokens.match[1]) as standard_name
from names
cross join lateral regexp_matches(normalize(names.historical_name, NFC), '[[:alpha:]]+(?:[-’''][[:alpha:]]+)*', 'g')
  with ordinality as tokens(match, position)
left join public.person_name_parts part on part.person_id = names.person_id and part.position = tokens.position
  and part.written = tokens.match[1]
left join lateral (
  select candidate.standard_name from public.person_name_variant_catalog candidate
  where candidate.name_kind = part.name_kind
    and (candidate.variant_key in (part.variant_key, normalize(lower(tokens.match[1]), NFC), public.person_name_key(tokens.match[1]))
         or candidate.standard_key = public.person_name_key(tokens.match[1]))
  order by (candidate.variant_key = normalize(lower(tokens.match[1]), NFC)) desc,
           (candidate.variant_key = part.variant_key) desc nulls last, candidate.variant_key
  limit 1
) variant on true
left join lateral (
  select min(candidate.name_kind) as kind, min(candidate.standard_name) as standard_name
  from public.person_name_variant_catalog candidate
  where part.name_kind is null and (
    candidate.variant_key in (normalize(lower(tokens.match[1]), NFC), public.person_name_key(tokens.match[1]))
    or candidate.standard_key = public.person_name_key(tokens.match[1])
  )
  having count(distinct candidate.name_kind) = 1 and count(distinct candidate.standard_name) = 1
) automatic on true;
revoke all on public.person_name_segments from public, anon, authenticated;
grant select on public.person_name_segments to service_role;

create or replace view public.person_composed_names with (security_invoker = true) as
select person_id, string_agg(standard_name, ' ' order by position) as search_name, max(historical_name) as historical_name
from public.person_name_segments group by person_id;
revoke all on public.person_composed_names from public, anon, authenticated;
grant select on public.person_composed_names to service_role;

-- Sobrenome familiar inferido, com separação explícita das ocorrências e fontes.
create view public.person_family_surname_inferences with (security_invoker = true) as
with parent_sources as (
  select child.person_id, father.person_id as father_id, array_agg(distinct child.record_id order by child.record_id) as source_record_ids
  from public.record_persons child join public.record_persons father using (record_id)
  join public.records record on record.id = child.record_id
  where child.person_id is not null and father.person_id <> child.person_id and (
    (record.record_type = 'baptism' and child.role = 'referred' and father.role = 'father')
    or (record.record_type = 'marriage' and child.role in ('spouse_a', 'spouse_b') and father.role = child.role || '_father')
  )
  group by child.person_id, father.person_id
), only_father as (
  select *, count(*) over (partition by person_id) as possibilities from parent_sources
), child_name as (
  select person_id from public.person_name_segments group by person_id
  having count(*) filter (where name_kind = 'surname') = 0
     and (count(*) = 1 or count(*) filter (where name_kind is null) = 0)
)
select parents.person_id, parents.father_id, parents.source_record_ids, 'inferred'::text as status,
       coalesce(father_name.family_name, father_name.last_candidate) as value
from only_father parents join child_name using (person_id)
cross join lateral (
  select string_agg(segment.written, ' ' order by segment.position) filter (
    where segment.name_kind = 'surname' or (segment.name_kind = 'connector' and segment.next_kind = 'surname')
  ) as family_name,
  max(segment.written) filter (where segment.name_kind is null and segment.position = segment.total and segment.total > 1) as last_candidate
  from (
    select written, name_kind, position, lead(name_kind) over (order by position) as next_kind,
           count(*) over () as total
    from public.person_name_segments where person_id = parents.father_id
  ) segment
) father_name
where parents.possibilities = 1 and coalesce(father_name.family_name, father_name.last_candidate) is not null;
revoke all on public.person_family_surname_inferences from public, anon, authenticated;
grant select on public.person_family_surname_inferences to service_role;

-- Cópia recuperável dos dez perfis fragmentados da auditoria, sem referências.
create table if not exists public.person_name_fragment_archive (
  person_id uuid primary key,
  snapshot jsonb not null,
  archived_at timestamptz not null default now()
);
alter table public.person_name_fragment_archive enable row level security;
revoke all on public.person_name_fragment_archive from public, anon, authenticated;
grant select on public.person_name_fragment_archive to service_role;

do $$
declare
  fragment record;
  dependency record;
  referenced boolean;
begin
  for fragment in
    select p.id, to_jsonb(p) as snapshot
    from public.persons p
    join (values
      ('3b9fad14-3966-4093-88b2-6894499adb60'::uuid, 'Herminia'),
      ('5c2f9e81-1212-4645-984a-0cf23d16b750', 'Herminia dos'),
      ('0a808894-4bcc-48bc-8f91-78ef8b353edd', 'Herminia dos Anjos An_'),
      ('5d786993-ee49-4d07-83f1-d5a0a5050ae6', 'Herminia dos Anjos An_ jos'),
      ('ce797c66-1537-4465-84e8-7df576aec8e1', 'dos Anjos Herminia An_ jos'),
      ('437b40bd-d38b-4b33-a202-5b49c64a8808', 'Anjos Herminia dos An_ jos'),
      ('88541344-907d-4f34-b842-1f77bded4e69', 'Anjos dos An_ jos'),
      ('30f0dd00-5f9d-4c32-89e4-5121d14d6c16', 'Anjos dos An_'),
      ('70e302d3-5e3c-4308-8acf-22aef81afecb', 'dos An_'),
      ('56a22d2a-9cc4-4f8a-bea7-d25f23bbe467', 'An_')
    ) audited(id, name) on audited.id = p.id and audited.name = p.name
    where not exists (select 1 from public.person_name_fragment_archive archive where archive.person_id = p.id)
      and not exists (
        select 1 from jsonb_each(to_jsonb(p) - array['id','name','created_at','updated_at']) field
        where field.value not in ('null'::jsonb, '[]'::jsonb, '{}'::jsonb, '""'::jsonb)
      )
    for update of p
  loop
    referenced := false;
    -- Inclui também referências configuradas com SET NULL ou CASCADE.
    for dependency in
      select constraint_row.conrelid::regclass as relation, reference.attname
      from pg_constraint constraint_row
      join pg_attribute target on target.attrelid = constraint_row.confrelid and target.attname = 'id'
      join pg_attribute reference on reference.attrelid = constraint_row.conrelid
        and reference.attnum = constraint_row.conkey[array_position(constraint_row.confkey, target.attnum)]
      where constraint_row.contype = 'f' and constraint_row.confrelid = 'public.persons'::regclass
        and target.attnum = any(constraint_row.confkey)
    loop
      execute format('select exists (select 1 from %s where %I = $1)', dependency.relation, dependency.attname)
        into referenced using fragment.id;
      exit when referenced;
    end loop;
    if not referenced then
      insert into public.person_name_fragment_archive(person_id, snapshot) values (fragment.id, fragment.snapshot);
      delete from public.persons where id = fragment.id;
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
