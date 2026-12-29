begin;
alter table public.persons add column merge_history jsonb not null default '[]';

create function public.merge_people(sources uuid[], replacement_code text, choices jsonb)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare
  target uuid := gen_random_uuid();
  first_profile jsonb;
  second_profile jsonb;
  merged jsonb;
  source_snapshot jsonb;
  source_mentions uuid[];
  source_events uuid[];
  relation record;
  assignments text;
begin
  if cardinality(sources) <> 2 or sources[1] is not distinct from sources[2]
     or replacement_code !~ '^[A-Z0-9]{8}$' then
    raise exception 'Selecione duas pessoas distintas.';
  end if;
  perform id from persons where id=any(sources) order by id for update;
  select to_jsonb(p) into first_profile from persons p where id=sources[1] and merged_into is null;
  select to_jsonb(p) into second_profile from persons p where id=sources[2] and merged_into is null;
  if first_profile is null or second_profile is null then
    raise exception 'Um dos perfis mudou. Reabra a comparação.';
  end if;
  if exists(select from family_people where code=replacement_code) then
    raise exception 'O ID já está em uso. Reabra a comparação.';
  end if;
  select jsonb_agg(to_jsonb(p)) into source_snapshot from person_profiles p where id=any(sources);
  select array_agg(s.mention_id) into source_mentions from person_vital_sources s
    join record_persons r on r.id=s.mention_id where r.person_id=any(sources);
  select array_agg(distinct event_id) into source_events
    from event_participants where person_id=any(sources);
  merged := jsonb_strip_nulls(second_profile) || jsonb_strip_nulls(first_profile) || choices;
  insert into persons(id, public_id, name, merge_history)
  values(target, replacement_code, choices->>'name', source_snapshot);

  insert into person_alternative_names(person_id,position,name)
    select target,row_number() over(order by name),name from (
      select name from person_alternative_names where person_id=any(sources)
      union select first_profile->>'name' union select second_profile->>'name'
    ) names where name<>choices->>'name';
  insert into person_profile_events(person_id,position,label,event_date,date_detail,place)
    select target,row_number() over(order by person_id,position),label,event_date,date_detail,place
    from person_profile_events where person_id=any(sources);
  insert into person_name_parts(person_id,position,written,name_kind,variant_key)
    select target,position,written,name_kind,variant_key from person_name_parts
    where person_id=(choices->>'name_source')::uuid;

  -- Os eventos anteriores mantêm participantes e fontes. O novo perfil
  -- terá seu próprio evento vital preferido, criado pelo gatilho existente.
  update events set profile_owner=null where profile_owner=any(sources);
  for relation in
    select c.conrelid::regclass as table_name,a.attname as column_name
    from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
    where c.contype='f' and c.confrelid='public.persons'::regclass and cardinality(c.conkey)=1
      and c.conrelid not in ('person_alternative_names'::regclass,'person_profile_events'::regclass,'person_name_parts'::regclass)
  loop
    execute format('update %s set %I=$1 where %I=any($2)',relation.table_name,relation.column_name,relation.column_name)
      using target,sources;
  end loop;
  insert into person_vital_sources(mention_id) select unnest(source_mentions) on conflict do nothing;

  select string_agg(format('%I=x.%I',a.attname,a.attname),',') into assignments
  from pg_attribute a where a.attrelid='persons'::regclass and a.attnum>0 and not a.attisdropped
    and a.attgenerated='' and a.attidentity='' and merged ? a.attname
    and a.attname not in ('id','public_id','merged_into','created_at','updated_at','merge_history');
  execute format('update persons p set %s from jsonb_populate_record(null::persons,$1) x where p.id=$2',assignments)
    using merged,target;
  if exists(select from unnest(source_events) as source(event_id)
    where not exists(select from event_participants p
      where p.event_id=source.event_id and p.person_id=target)) then
    raise exception 'A transferência dos eventos ficou incompleta.';
  end if;
  delete from persons where id=any(sources);
  return target;
end $$;

revoke all on function public.merge_people(uuid[],text,jsonb) from public,anon,authenticated;
grant execute on function public.merge_people(uuid[],text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
