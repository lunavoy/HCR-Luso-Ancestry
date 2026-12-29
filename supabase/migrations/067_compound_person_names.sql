begin;

alter table public.person_name_variants
  add column if not exists name_kind text not null default 'given'
    check (name_kind in ('given', 'surname', 'connector'));
alter table public.person_name_variants
  drop constraint if exists person_name_variants_pkey;
alter table public.person_name_variants
  add primary key (name_kind, variant_key);

insert into public.person_name_variants
  (name_kind, variant_key, variant, standard_key, standard_name, source_reference)
values
  ('given', 'adelia', 'Adelia', 'adelia', 'Adélia', 'Adélia Augusta, exemplo informado para o acervo'),
  ('given', 'augusta', 'Augusta', 'augusta', 'Augusta', 'Adélia Augusta, exemplo informado para o acervo'),
  ('given', 'herminia', 'Herminia', 'herminia', 'Hermínia', 'Batismos de Santa Valha, 1889'),
  ('given', 'anjos', 'Anjos', 'anjos', 'Anjos', 'Hermínia dos Anjos, batismos de Santa Valha, 1889'),
  ('surname', 'hoffman', 'Hoffman', 'hoffman', 'Hoffman', 'Johann Hoffman, exemplo informado para o acervo'),
  ('surname', 'souza', 'Souza', 'sousa', 'Sousa', 'https://palmares.ifch.unicamp.br/pf-palmares/pgb/2021-11/Nomes%20pr%C3%B3prios_0.pdf'),
  ('connector', 'de', 'de', 'de', 'de', 'Partícula do nome'),
  ('connector', 'da', 'da', 'da', 'da', 'Partícula do nome'),
  ('connector', 'do', 'do', 'do', 'do', 'Partícula do nome'),
  ('connector', 'das', 'das', 'das', 'das', 'Partícula do nome'),
  ('connector', 'dos', 'dos', 'dos', 'dos', 'Partícula do nome'),
  ('connector', 'e', 'e', 'e', 'e', 'Partícula do nome')
on conflict (name_kind, variant_key) do nothing;

create table public.person_name_parts (
  person_id uuid not null references public.persons(id) on delete cascade,
  position integer not null check (position > 0),
  written text not null check (length(btrim(written)) between 1 and 80),
  name_kind text not null check (name_kind in ('given', 'surname', 'connector')),
  variant_key text,
  primary key (person_id, position),
  foreign key (name_kind, variant_key) references public.person_name_variants(name_kind, variant_key)
);

create index person_name_parts_variant_idx on public.person_name_parts (name_kind, variant_key);
alter table public.person_name_parts enable row level security;
revoke all on public.person_name_parts from public, anon, authenticated;
grant select, insert, delete on public.person_name_parts to service_role;

create view public.person_composed_names with (security_invoker = true) as
select part.person_id,
       string_agg(coalesce(variant.standard_name, part.written), ' ' order by part.position) as search_name
from public.person_name_parts part
left join public.person_name_variants variant using (name_kind, variant_key)
group by part.person_id;

revoke all on public.person_composed_names from public, anon, authenticated;
grant select on public.person_composed_names to service_role;

-- A ordem e a função são editoriais. Nenhuma partícula classifica o termo seguinte.
create function public.replace_person_name_parts(person uuid, parts jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.persons where id = person for update;
  if not found then
    raise exception 'Pessoa não encontrada' using errcode = '23503';
  end if;
  delete from public.person_name_parts where person_id = person;
  insert into public.person_name_parts (person_id, position, written, name_kind, variant_key)
  select person, item.ordinality, item.value->>'written', item.value->>'name_kind', variant.variant_key
  from jsonb_array_elements(parts) with ordinality as item(value, ordinality)
  left join public.person_name_variants variant
    on variant.name_kind = item.value->>'name_kind'
   and variant.variant_key = item.value->>'variant_key';
end;
$$;

revoke all on function public.replace_person_name_parts(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_person_name_parts(uuid, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
