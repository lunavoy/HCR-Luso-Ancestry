begin;
set local lock_timeout='5s';
set local search_path=public,pg_catalog;

-- Só a ligação marcada autoriza a atualização automática de uma ocorrência.
alter table event_sources add column sync_kind text,
 add foreign key(event_id,sync_kind) references events(event_id,event_type_id) on delete cascade,
 add unique(source_record_id,sync_kind);
create unique index one_event_editor on event_sources(event_id) where sync_kind is not null;
alter table event_participants add column source_mention_id uuid references record_persons(id) on delete cascade,
 add unique(source_mention_id,event_id);
alter table events add column profile_owner uuid references persons(id),
 add unique(profile_owner,event_type_id),
 add column date_end date, add column end_precision text,
 add column period_description text,
 drop constraint events_qualifier_check;
-- A restrição de 086 impedia períodos amplos sem data.
do $$
declare c text;
begin
 select conname into strict c from pg_constraint where conrelid='public.events'::regclass
 and contype='c' and pg_get_constraintdef(oid) like '%event_date IS NOT NULL%qualifier%';
 execute format('alter table public.events drop constraint %I',c);
end $$;
alter table events add check(qualifier in ('on','before','after','about','calculated','between','broad')),
 add check(event_date is not null or qualifier in ('on','broad')),
 add check(qualifier<>'broad' or nullif(btrim(period_description),'') is not null),
 add check((qualifier='between')=(date_end is not null)),
 add check((date_end is null)=(end_precision is null)),
 add check(end_precision in ('day','month','year')),
 add check(end_precision='day' or extract(day from date_end)=1),
 add check(end_precision<>'year' or extract(month from date_end)=1),
 add check(date_end is null or (isfinite(date_end) and event_date < date_end +
 case end_precision when 'year' then interval '1 year' when 'month' then interval '1 month' else interval '1 day' end)),
 add check(event_time is null or (event_date is not null and date_precision='day' and qualifier='on')),
 add check(profile_owner is null or event_type_id in ('birth','death'));

insert into event_roles values ('late_husband','Marido falecido');
insert into event_type_roles values ('marriage','late_wife',false),('marriage','late_husband',false),('death','late_husband',false);

-- Adotar somente as importações identificadas de 086.
update event_sources s set sync_kind=e.event_type_id from events e
 where s.event_id=e.event_id and (select count(*) from event_sources z where z.event_id=e.event_id)=1;
update event_participants a set source_mention_id=p.id
 from event_sources s join record_persons p on p.record_id=s.source_record_id
 where s.event_id=a.event_id and s.sync_kind is not null and a.person_id=p.person_id
 and a.role_id=case when p.role='referred' then case s.sync_kind when 'birth' then 'child'
 when 'death' then 'deceased' else 'baptized' end else p.role end;
update events e set profile_owner=a.person_id from event_participants a join persons p on a.person_id=p.id
 where e.event_id=a.event_id and a.is_main and not exists(select from event_sources s where s.event_id=e.event_id)
 and e.event_date=case e.event_type_id when 'death' then p.death_date when 'birth' then p.birth_date end;

create function public.write_event_date(eid uuid, detail jsonb, dt date, raw_date text)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare anchor_date date:=coalesce((detail->>'anchor')::date,dt);
begin
 if detail is not null and (jsonb_typeof(detail)<>'object' or
 (detail->>'anchor' is null and coalesce(detail->>'qualifier','on')<>'broad')) then
 raise exception 'Data histórica incompleta' using errcode='23514'; end if;
 update events set event_date=anchor_date,date_text=raw_date,
 date_precision=case when anchor_date is not null then coalesce(detail->>'precision','day') end,
 qualifier=coalesce(detail->>'qualifier','on'),date_end=(detail->>'end')::date,
 end_precision=case when detail->>'end' is not null then coalesce(detail->>'end_precision',detail->>'precision','day') end,
 period_description=detail->>'description',event_time=(detail->>'time')::time,
 time_approximate=case when detail->>'time' is not null then (detail->>'time_approximate')::boolean end
 where event_id=eid;
end $$;

create function public.sync_record_events(rid uuid, reset_kind text default null)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
 kind text; main_kind text; eid uuid; active boolean; raw_date text; detail jsonb; dt date;
 location text; loc uuid; c record_content%rowtype; b baptism_record_content%rowtype;
begin
 select record_type into main_kind from records where id=rid for update;
 select * into c from record_content where record_id=rid;
 select * into b from baptism_record_content where record_id=rid;
 for kind in select sync_kind from event_sources where source_record_id=rid and sync_kind is not null
 union select main_kind where main_kind in ('baptism','marriage','death')
 union select 'birth' where main_kind='baptism'
 loop
  select event_id into eid from event_sources where source_record_id=rid and sync_kind=kind for update;
  active:=c.record_id is not null and (main_kind=kind or (kind='birth' and main_kind='baptism' and
   (nullif(trim(b.birth_datetime),'') is not null or b.birth_date_detail is not null or nullif(trim(b.birth_place),'') is not null)))
   and exists(select from record_persons p where p.record_id=rid and
    case when main_kind='marriage' then p.role in ('spouse_a','spouse_b') else p.role='referred' end
    and (p.person_id is not null or nullif(trim(p.name),'') is not null));
  if not coalesce(active,false) then
   if eid is not null then
    delete from event_sources where event_id=eid and source_record_id=rid;
    if exists(select from event_sources where event_id=eid) or
       exists(select from event_participants where event_id=eid and source_mention_id is null) then
     update event_participants set source_mention_id=null where event_id=eid;
    else delete from events where event_id=eid; end if;
   end if;
   continue;
  end if;
  if eid is null then
   -- Uma associação editorial existente tem precedência.
   if exists(select from event_sources s join events e using(event_id)
             where s.source_record_id=rid and e.event_type_id=kind) then continue; end if;
   insert into events(event_type_id) values(kind) returning event_id into eid;
   insert into event_sources(event_id,source_record_id,sync_kind) values(eid,rid,kind);
  end if;
  if kind='birth' then
   raw_date:=b.birth_datetime; detail:=b.birth_date_detail; location:=b.birth_place;
   dt:=case when raw_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raw_date::date end;
  else
   raw_date:=c.event_datetime; detail:=c.event_date_detail; location:=c.place; dt:=c.event_date;
  end if;
  -- Preservar as leituras de 087 quando apenas nomes ou locais mudam.
  if detail is not null or dt is not null or reset_kind=kind or
    exists(select from events where event_id=eid and date_text is distinct from raw_date) then
   perform write_event_date(eid,detail,dt,raw_date);
  end if;
  select (array_agg(distinct place_id))[1] into loc from record_field_mentions
   where record_id=rid and field_name=case when kind='birth' then 'birth_place' else 'place' end
   and place_id is not null having count(distinct place_id)=1;
  update events set place_id=loc,place_text=location where event_id=eid;

  delete from event_participants a where a.event_id=eid and a.source_mention_id is not null
   and not exists(select from record_persons p where p.id=a.source_mention_id and p.record_id=rid
    and p.role not in ('scribe','other','mentioned') and (kind<>'birth' or p.role in ('referred','father','mother'))
    and p.person_id is not distinct from a.person_id
    and (p.role=a.role_id or (p.role='referred' and a.is_main)));
  insert into event_participants(event_id,event_type_id,person_id,role_id,is_main,name_as_written,source_mention_id)
  select eid,kind,p.person_id,case when p.role='referred' then case kind when 'birth' then 'child'
   when 'death' then 'deceased' when 'baptism' then 'baptized' end else p.role end,
   p.role in ('referred','spouse_a','spouse_b'),nullif(p.name,''),p.id
  from record_persons p where p.record_id=rid and p.role not in ('scribe','other','mentioned')
   and (kind<>'birth' or p.role in ('referred','father','mother'))
  on conflict(source_mention_id,event_id) do update set name_as_written=excluded.name_as_written,
   role_id=excluded.role_id,is_main=excluded.is_main,person_id=excluded.person_id;
  if kind='baptism' then
   if b.record_id is null then delete from baptism_details where event_id=eid;
   else insert into baptism_details(event_id,legitimacy_status) values(eid,b.legitimacy_status)
   on conflict(event_id) do update set legitimacy_status=excluded.legitimacy_status; end if;
  elsif kind='marriage' then
   insert into marriage_details(event_id,dispensations,regime)
   select eid,dispensations,regime from marriage_record_content where record_id=rid
   on conflict(event_id) do update set dispensations=excluded.dispensations,regime=excluded.regime;
   if not found then delete from marriage_details where event_id=eid; end if;
  elsif kind='death' then
   insert into death_details(event_id,cause_of_death,burial_datetime_text,burial_place_text)
   select eid,cause_of_death,burial_datetime,burial_place from death_record_content where record_id=rid
   on conflict(event_id) do update set cause_of_death=excluded.cause_of_death,
    burial_datetime_text=excluded.burial_datetime_text,burial_place_text=excluded.burial_place_text;
   if not found then delete from death_details where event_id=eid; end if;
  end if;
 end loop;
end $$;

create function public.refresh_record_events() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
declare rid uuid; reset_kind text;
begin
 if tg_table_name='records' then
  if tg_op='DELETE' then
   -- Desvincular participações antes da exclusão em cascata das menções.
   delete from events e using event_sources s where s.source_record_id=old.id
    and s.sync_kind is not null and e.event_id=s.event_id
    and not exists(select from event_sources x where x.event_id=e.event_id and x.source_record_id<>old.id)
    and not exists(select from event_participants a where a.event_id=e.event_id and a.source_mention_id is null);
   update event_participants a set source_mention_id=null from record_persons p
    where p.id=a.source_mention_id and p.record_id=old.id;
   delete from event_sources where source_record_id=old.id;
   return old;
  end if;
  perform sync_record_events(new.id);
  return new;
 end if;
 if tg_table_name='record_field_mentions' then
  if not ((tg_op<>'INSERT' and old.field_name in ('place','birth_place') and old.place_id is not null)
       or (tg_op<>'DELETE' and new.field_name in ('place','birth_place') and new.place_id is not null)) then return null; end if;
 end if;
 if tg_op='UPDATE' then
  if old.record_id<>new.record_id then perform sync_record_events(old.record_id); end if;
  if tg_table_name='record_content' then
   if (old.event_date,old.event_date_detail) is distinct from (new.event_date,new.event_date_detail) then
    select record_type into reset_kind from records where id=new.record_id;
   end if;
  elsif tg_table_name='baptism_record_content' then
   if old.birth_date_detail is distinct from new.birth_date_detail then reset_kind:='birth'; end if;
  end if;
 end if;
 rid:=case when tg_op='DELETE' then old.record_id else new.record_id end;
 if exists(select from records where id=rid) then perform sync_record_events(rid,reset_kind); end if;
 return null;
end $$;
create trigger refresh_events after update of record_type on records
 for each row when(old.record_type is distinct from new.record_type) execute function refresh_record_events();
create trigger remove_event_source before delete on records for each row execute function refresh_record_events();
do $$
declare t text; rid uuid;
begin
 foreach t in array array['record_content','baptism_record_content','marriage_record_content','death_record_content',
 'record_persons','record_field_mentions'] loop
  execute format('create trigger refresh_events after insert or update or delete on public.%I
   for each row execute function public.refresh_record_events()',t);
 end loop;
 for rid in select record_id from record_content loop perform sync_record_events(rid); end loop;
end $$;

create function public.refresh_profile_events() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
declare v record; eid uuid;
begin
 for v in select * from (values
  ('birth',new.birth_date,new.birth_date_detail,new.birth_place,'child'),
  ('death',new.death_date,new.death_date_detail,new.death_place,'deceased')
 ) vdata(kind,dt,detail,location,role_id)
 loop
  select event_id into eid from events where profile_owner=new.id and event_type_id=v.kind;
  if eid is not null and exists(select from event_sources where event_id=eid) then
   update events set profile_owner=null where event_id=eid;
   continue;
  end if;
  if new.merged_into is not null or (v.dt is null and v.detail is null) then
   if eid is not null then
    if exists(select from event_participants where event_id=eid and person_id is distinct from new.id) then
     update events set profile_owner=null where event_id=eid;
    else delete from events where event_id=eid; end if;
   end if;
   continue;
  end if;
  if eid is null then
   if exists(select from event_participants where person_id=new.id and is_main and event_type_id=v.kind)
    then continue; end if;
   insert into events(event_type_id,profile_owner) values(v.kind,new.id) returning event_id into eid;
   insert into event_participants(event_id,event_type_id,person_id,role_id,is_main)
    values(eid,v.kind,new.id,v.role_id,true);
  end if;
  perform write_event_date(eid,v.detail,v.dt,null);
  update events set place_text=v.location where event_id=eid;
 end loop;
 return null;
end $$;
create trigger refresh_profile_events after insert or update of birth_date,death_date,birth_date_detail,
 death_date_detail,birth_place,death_place,merged_into on persons for each row execute function refresh_profile_events();

revoke execute on function write_event_date(uuid,jsonb,date,text),sync_record_events(uuid,text),
 refresh_record_events(),refresh_profile_events() from public,anon,authenticated;
grant execute on function write_event_date(uuid,jsonb,date,text),sync_record_events(uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
