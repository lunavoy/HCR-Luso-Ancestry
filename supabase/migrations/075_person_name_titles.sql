begin;

alter table public.person_name_variants
  drop constraint if exists person_name_variants_name_kind_check,
  add constraint person_name_variants_name_kind_check check (name_kind in ('given', 'surname', 'connector', 'title'));

alter table public.person_name_parts
  drop constraint if exists person_name_parts_name_kind_check,
  add constraint person_name_parts_name_kind_check check (name_kind in ('given', 'surname', 'connector', 'title'));

drop view if exists public.person_family_surname_inferences;
drop view if exists public.person_composed_names;
drop view if exists public.person_name_segments;
drop view if exists public.person_name_variant_catalog;

alter table public.person_name_variants drop column if exists source_reference;

insert into public.person_name_variants (name_kind, variant_key, variant, standard_key, standard_name)
values
  ('title', 'd', 'D', 'dona', 'Dona'),
  ('title', 'd.', 'D.', 'dona', 'Dona'),
  ('title', 'rev.', 'Rev.', 'reverendo', 'Reverendo'),
  ('title', 'reverendᵒ', 'Reverendᵒ', 'reverendo', 'Reverendo'),
  ('title', 'reverendº', 'Reverendº', 'reverendo', 'Reverendo'),
  ('title', 'reverend°', 'Reverend°', 'reverendo', 'Reverendo'),
  ('title', 'exmᵒ', 'Exmᵒ', 'excelentissimo', 'Excelentíssimo'),
  ('title', 'exmº', 'Exmº', 'excelentissimo', 'Excelentíssimo'),
  ('title', 'sr.', 'Sr.', 'senhor', 'Senhor'),
  ('title', 'sra.', 'Sra.', 'senhora', 'Senhora'),
  ('title', 'cap.', 'Cap.', 'capitao', 'Capitão'),
  ('connector', $abrev$d'$abrev$, $abrev$d'$abrev$, 'de', 'de'),
  ('connector', 'd’', 'd’', 'de', 'de'),
  ('given', 'joze', 'Joze', 'jose', 'José'),
  ('given', 'jozé', 'Jozé', 'jose', 'José'),
  ('title', 'dona', 'Dona', 'dona', 'Dona'),
  ('title', 'senhor', 'Senhor', 'senhor', 'Senhor'),
  ('title', 'senhora', 'Senhora', 'senhora', 'Senhora'),
  ('title', 'excelentissimo', 'Excelentíssimo', 'excelentissimo', 'Excelentíssimo'),
  ('title', 'excelentissima', 'Excelentíssima', 'excelentissima', 'Excelentíssima'),
  ('title', 'padre', 'Padre', 'padre', 'Padre'),
  ('title', 'paroco', 'Pároco', 'paroco', 'Pároco'),
  ('title', 'reverendo', 'Reverendo', 'reverendo', 'Reverendo'),
  ('title', 'capitao', 'Capitão', 'capitao', 'Capitão'),
  ('title', 'tenente', 'Tenente', 'tenente', 'Tenente'),
  ('title', 'coronel', 'Coronel', 'coronel', 'Coronel'),
  ('title', 'general', 'General', 'general', 'General')
on conflict (name_kind, variant_key) do nothing;

create view public.person_name_variant_catalog with (security_invoker = true) as
select variant.name_kind, variant.variant_key, variant.variant, variant.standard_key,
       coalesce(given.name, surname.name, variant.standard_name) as standard_name
from public.person_name_variants variant
left join public.given_name_standards given on given.key = variant.given_standard_key
left join public.surname_standards surname on surname.key = variant.surname_standard_key;
revoke all on public.person_name_variant_catalog from public, anon, authenticated;
grant select on public.person_name_variant_catalog to service_role;

create or replace view public.person_name_segments with (security_invoker = true) as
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
cross join lateral regexp_matches(normalize(names.historical_name, NFC), '[[:alpha:]]+(?:[-’''][[:alpha:]]+)*[’''°.]*', 'g')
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
  where part.name_kind is null
    and (candidate.name_kind <> 'title' or tokens.position = 1)
    and (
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

-- Reúne as assinaturas do pároco no acervo de Santa Valha sem alterar a grafia dos assentos.
with signed as (
  select rp.id, rp.person_id, rp.name
  from public.record_persons rp
  join public.records r on r.id = rp.record_id
  join public.documents d on d.id = r.document_id
  left join public.record_content c on c.record_id = r.id
  left join public.places p on p.id = c.parish_id
  where rp.role = 'scribe' and rp.person_id is not null
    and (public.person_name_key(coalesce(d.metadata->>'parish', '')) = 'santa valha'
         or public.person_name_key(coalesce(p.name, '')) = 'santa valha')
    and regexp_replace(public.person_name_key(btrim(rp.name)), '[[:space:]]+', ' ', 'g')
        in ('jose goncalves chaves', 'joze goncalves chaves')
), canonical as (
  select person_id from signed
  group by person_id
  order by bool_or(name = 'José Gonçalves Chaves') desc, count(*) desc, person_id
  limit 1
)
update public.record_persons rp
set person_id = canonical.person_id
from signed cross join canonical
where rp.id = signed.id and rp.person_id <> canonical.person_id;

commit;
