begin;
set local search_path=public,pg_catalog;
set local lock_timeout='5s';
lock table persons in share row exclusive mode;
create table person_alternative_names(
 person_id uuid references persons on delete cascade,
 position integer check(position>0), name text not null check(btrim(name)<>''),
 primary key(person_id,position),unique(person_id,name)
);
create table person_vital_sources(
 mention_id uuid primary key references record_persons(id) on delete cascade
);
create table person_profile_events(
 person_id uuid references persons on delete cascade,
 position integer check(position>0),label text not null check(btrim(label)<>''),
 event_date date, date_detail jsonb, place text,primary key(person_id,position),
 check(date_detail is null or jsonb_typeof(date_detail)='object')
);
insert into person_alternative_names select id,n,x from persons cross join lateral unnest(alternative_names) with ordinality t(x,n);
do $$
begin
 if exists(select from persons p cross join lateral unnest(p.vital_source_ids) t(mid)
 where not exists(select from record_persons r where r.id=mid and r.person_id=p.id))
 then raise exception 'Fonte vital sem vínculo com a pessoa'; end if;
end $$;
insert into person_vital_sources select unnest(vital_source_ids) from persons;
insert into person_profile_events select id,n,x->>'label',(x->>'date')::date,nullif(x->'date_detail','null'),x->>'place'
 from persons cross join lateral jsonb_array_elements(other_events) with ordinality t(x,n);

-- Uma vinculação de identidade nova exige reavaliar a evidência.
create function clear_vital_selection() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin delete from person_vital_sources where mention_id=old.id; return null; end $$;
revoke all on function clear_vital_selection() from public,anon,authenticated;
create trigger clear_vital_selection after update of person_id on record_persons for each row
 when(old.person_id is distinct from new.person_id) execute function clear_vital_selection();

alter table persons drop column alternative_names,drop column vital_source_ids,drop column other_events;
create view person_profiles with(security_invoker=true) as
 select p.*,
 array(select a.name from person_alternative_names a where a.person_id=p.id order by a.position) alternative_names,
 array(select s.mention_id from person_vital_sources s join record_persons r on r.id=s.mention_id
       where r.person_id=p.id order by s.mention_id) vital_source_ids,
 coalesce((select jsonb_agg(jsonb_build_object('label',e.label,'date',e.event_date,'date_detail',e.date_detail,
 'place',e.place) order by e.position) from person_profile_events e where e.person_id=p.id),'[]') other_events
 from persons p;

create function save_person_profile(pid uuid,patch jsonb) returns uuid language plpgsql
security invoker set search_path=public,pg_catalog as $$
declare assignments text; mid uuid;
begin
 perform 1 from persons where id=pid for update;
 if not found then return null; end if;
 if patch ? 'alternative_names' then
  delete from person_alternative_names where person_id=pid;
  insert into person_alternative_names select pid,n,btrim(x)
   from jsonb_array_elements_text(patch->'alternative_names') with ordinality t(x,n);
 end if;
 if patch ? 'vital_source_ids' then
  delete from person_vital_sources s using record_persons r where s.mention_id=r.id and r.person_id=pid;
  for mid in select value::uuid from jsonb_array_elements_text(patch->'vital_source_ids') loop
   perform 1 from record_persons where id=mid and person_id=pid for update;
   if not found then raise exception 'Fonte de outra pessoa' using errcode='23514'; end if;
   insert into person_vital_sources values(mid);
  end loop;
 end if;
 if patch ? 'other_events' then
  delete from person_profile_events where person_id=pid;
  insert into person_profile_events select pid,n,x->>'label',(x->>'date')::date,nullif(x->'date_detail','null'),x->>'place'
   from jsonb_array_elements(patch->'other_events') with ordinality t(x,n);
 end if;
 patch:=patch-array['other_events','alternative_names','vital_source_ids'];
 if exists(select from jsonb_object_keys(patch) k where k not in
 ('name','sex','married_name','familysearch_id','birth_date','death_date','birth_date_detail','death_date_detail',
 'birth_place','death_place','historical_name_override')) then raise exception 'Campo de perfil desconhecido' using errcode='23514'; end if;
 select string_agg(format('%I=x.%I',k,k),',') into assignments from jsonb_object_keys(patch) k;
 if assignments is not null then
  execute format('update persons p set %s from jsonb_populate_record(null::persons,$1) x where p.id=$2',assignments)
  using patch,pid;
 end if;
 return pid;
end $$;
alter table person_alternative_names enable row level security;
alter table person_vital_sources enable row level security;
alter table person_profile_events enable row level security;
revoke all on person_alternative_names,person_vital_sources,person_profile_events,person_profiles from public,anon,authenticated;
grant select,insert,update,delete on person_alternative_names,person_vital_sources,person_profile_events to service_role;
grant select on person_profiles to service_role;
revoke all on function save_person_profile(uuid,jsonb) from public,anon,authenticated;
grant execute on function save_person_profile(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
