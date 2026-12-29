begin;

alter table public.places
  add column if not exists geojson jsonb;

update public.places cemetery
set freguesia_code = coalesce(cemetery.freguesia_code, locality.freguesia_code),
    concelho_code = coalesce(cemetery.concelho_code, locality.concelho_code),
    distrito_code = coalesce(cemetery.distrito_code, locality.distrito_code)
from public.places locality
where cemetery.kind = 'cemiterio'
  and cemetery.cemetery_details ->> 'locality_id' = locality.id::text
  and (cemetery.freguesia_code is null
    or cemetery.concelho_code is null
    or cemetery.distrito_code is null);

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
    or (subject_kind in ('aldeia','lugar','quinta','casal','sitio','toponimo','igreja','cemiterio')
        and target_kind in ('freguesia','freguesia_atual'))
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

commit;
