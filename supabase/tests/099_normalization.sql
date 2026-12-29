begin;
set local role service_role;
do $$
declare pid uuid; sample uuid; original_count int; found_count int; test_id uuid:=gen_random_uuid(); test_row jsonb;
begin
 select count(*) into found_count from person_name_variant_catalog where name_kind='given' and
 variant in ('Luiza','Luíza','Luisa','Luísa') and standard_name='Luísa';
 if found_count<>4 then raise exception 'Grupo Luísa incompleto'; end if;
 select count(*) into original_count from documentary_name_parts;
 if original_count=0 then raise exception 'Faltam grafias'; end if;
 select person_id into strict pid from record_persons where person_id is not null limit 1;
 perform save_person_profile(pid,'{"alternative_names":["Teste"],"other_events":[{"label":"Ensaio","date":"1900-01-01"}]}');
 if not exists(select from person_profiles where id=pid and alternative_names=array['Teste']
 and other_events->0->>'date'='1900-01-01') then raise exception 'Perfil não recomposto'; end if;
 perform save_name_spelling('given','Luiza','luiza','Luísa',true);
 select id into sample from places limit 1;
 select * into test_row from save_list_owner('places',sample::text,'{"aliases":["Forma A","Forma B"]}');
 if test_row->'aliases' is distinct from '["Forma A","Forma B"]'::jsonb then raise exception 'Lista de lugares'; end if;
 perform save_list_owner('ai_workers',null,jsonb_build_object('id',test_id,'device','cpu','last_seen_at',now(),'kinds',array['train']));
 perform save_list_owner('ai_workers',null,jsonb_build_object('id',test_id,'device','cpu','last_seen_at',now(),'kinds',array['align_words']));
 if not exists(select from ai_workers_expanded where id=test_id::text and kinds=array['align_words']) then raise exception 'Lista de tarefas'; end if;
 insert into events(event_id,event_type_id,event_date,date_precision,qualifier) values(test_id,'birth','1905-01-01','year','after');
 if not exists(select from event_chronology where event_id=test_id and iso_date='1905' and lower(possible_days)='1906-01-01')
 then raise exception 'Limite anual'; end if;
 begin
  update events set event_time='12:00',time_precision='hour' where event_id=test_id;
  raise exception 'Horário sem dia aceito';
 exception when check_violation then null; end;
 update events set qualifier='on',date_precision='day',event_time='12:15',time_precision='minute' where event_id=test_id;
 if not exists(select from event_chronology where event_id=test_id and iso_time='12:15') then raise exception 'Minutos'; end if;
 begin
  update events set time_precision='hour' where event_id=test_id;
  raise exception 'Precisão de hora com minutos aceita';
 exception when check_violation then null; end;
end $$;
rollback;
