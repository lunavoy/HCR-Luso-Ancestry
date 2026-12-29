begin;
set local role service_role;
do $$
declare rid uuid; eid uuid; previous_id uuid; v text; last_change timestamptz;
begin
 select source_record_id,event_id into strict rid,eid from event_sources where sync_kind='marriage' limit 1;
 select id,name into strict previous_id,v from record_persons where record_id=rid and seq=1;
 perform save_record_event(rid,'marriage','{}','{"witness_a":"Luiza"}','[]',false,false,'[]','{}');
 if not exists(select from record_persons p join documentary_names d on p.id=d.mention_id where p.record_id=rid
  and p.seq=126 and d.written='Luiza' and d.standard_name='Luísa')
 or not exists(select from event_participants where event_id=eid and role_id='witness' and name_as_written='Luiza')
 or not exists(select from marriage_record_content_expanded where record_id=rid and witness_a='Luiza')
 then raise exception 'Falha na sincronização da testemunha'; end if;
 if not exists(select from record_persons where id=previous_id and name=v) then raise exception 'Alteração de nubente'; end if;
 select updated_at into last_change from record_content where record_id=rid;
 perform save_record_event(rid,'marriage','{}','{"witness_a":"Luiza"}','[]',false,false,'[]','{}');
 if last_change is distinct from (select updated_at from record_content where record_id=rid) then raise exception 'Regravação'; end if;
end $$;
rollback;
