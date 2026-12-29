begin;
do $$
declare a uuid; b uuid; s uuid;
begin
 select id into strict s from records limit 1;
 insert into events(event_type_id,event_date,date_precision) values ('birth','1800-01-01','year') returning event_id into a;
 insert into events(event_type_id,event_date,date_precision) values ('baptism','1800-02-01','month') returning event_id into b;
 insert into event_sources values (a,s),(b,s);
 insert into event_sources select a,id from records where id<>s limit 1;
 insert into event_participants(event_id,event_type_id,role_id,is_main,name_as_written)
 values (a,'birth','child',true,'Maria');
 begin
  insert into events(event_type_id,event_date,date_precision) values ('death','1800-02-03','month');
  raise exception 'Precisão inválida aceita';
 exception when check_violation then null; end;
 begin
  insert into marriage_details(event_id) values (a);
  raise exception 'Detalhe incompatível aceito';
 exception when foreign_key_violation then null; end;
 begin
  insert into event_participants(event_id,event_type_id,role_id,is_main,name_as_written)
  values(a,'birth','godfather',false,'João');
  raise exception 'Papel incompatível aceito';
 exception when foreign_key_violation then null; end;
 begin
  insert into event_participants(event_id,event_type_id,role_id,is_main) values(a,'birth','mother',false);
  raise exception 'Participação vazia aceita';
 exception when check_violation then null; end;
 begin
  insert into event_sources values(a,s);
  raise exception 'Fonte duplicada aceita';
 exception when unique_violation then null; end;
end $$;
rollback;
