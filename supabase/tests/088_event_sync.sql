begin;
do $$
declare rid uuid; eid uuid; pid uuid:=gen_random_uuid(); original text; other_id uuid;
begin
 select source_record_id,event_id into strict rid,eid from event_sources where sync_kind='baptism' limit 1;
 select name into original from record_persons where record_id=rid and role='referred';
 perform save_record_event(rid,'baptism','{"place":"Teste"}','{"legitimacy_status":"legitimate"}',
  '[{"seq":1,"role":"referred","name":"Exemplo"}]',false,false,'[]','{}');
 if not exists(select from event_participants where event_id=eid and is_main and name_as_written='Exemplo')
 or not exists(select from events where event_id=eid and place_text='Teste')
 then raise exception 'Edição não sincronizada'; end if;
 begin
  perform save_record_event(rid,'baptism','{"place":"Erro"}','{}',
   '[{"seq":1,"role":"spouse_a","name":"Erro"}]',false,false,'[]','{}');
  raise exception 'Papel inválido aceito';
 exception when check_violation then null; end;
 if exists(select from record_content where record_id=rid and place='Erro') then raise exception 'Gravação parcial'; end if;
 update record_content set event_date=null,event_date_detail='{"anchor":"1880-01-01","precision":"year","qualifier":"between","end":"1885-01-01"}' where record_id=rid;
 if not exists(select from events where event_id=eid and date_end='1885-01-01' and date_precision='year') then raise exception 'Intervalo perdido'; end if;
 update record_content set event_date_detail=null where record_id=rid;
 if exists(select from events where event_id=eid and event_date is not null) then raise exception 'Data residual'; end if;
 insert into persons(id,name,death_date) values(pid,'Teste','1900-01-01');
 update persons set death_date='1901-01-01' where id=pid;
 if not exists(select from events where profile_owner=pid and event_date='1901-01-01') then raise exception 'Perfil incorreto'; end if;
 update persons set death_date=null where id=pid;
 if exists(select from events where profile_owner=pid) then raise exception 'Óbito residual'; end if;
 select id into other_id from records where id<>rid and record_type='other' limit 1;
 insert into event_sources(event_id,source_record_id) values(eid,other_id);
 delete from record_content where record_id=rid;
 if not exists(select from event_sources where event_id=eid and source_record_id=other_id) then raise exception 'Perda de segunda fonte'; end if;
 perform save_record_event(rid,'baptism','{}','{}','[]',false,false,'[]','{}');
 if not exists(select from event_sources where source_record_id=rid and sync_kind='baptism') then raise exception 'Falta de novo evento'; end if;
end $$;
rollback;
