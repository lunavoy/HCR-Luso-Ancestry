begin;
set local search_path = public, pg_catalog;
set local lock_timeout = '5s';
-- A tabela experimental existe apenas no projeto remoto.
do $$
begin
 if to_regclass('public.events') is not null then
   lock table public.events in access exclusive mode;
   if exists(select from public.events) then raise exception 'Revisar events antes da migração'; end if;
   alter table public.events rename to events_legacy_086;
   alter table events_legacy_086 enable row level security;
   revoke all on events_legacy_086 from public, anon, authenticated;
 end if;
end $$;

create table event_types (
 event_type_id text primary key, label_pt text unique not null
);
insert into event_types values ('birth','Nascimento'),('baptism','Batismo'),('marriage','Casamento'),('death','Óbito');

create table events (
 event_id uuid default gen_random_uuid() primary key,
 event_type_id text not null references event_types,
 event_date date,
 date_precision text check(date_precision in ('day','month','year')),
 qualifier text not null default 'on' check(qualifier in ('on','before','after','about')),
 event_time time,
 time_approximate boolean,
 date_text text,
 place_id uuid references places(id),
 place_text text,
 unique(event_id,event_type_id),
 check ((event_date is null) = (date_precision is null)),
 check (event_date is not null or qualifier='on'),
 check (event_date is null or isfinite(event_date)),
 check (date_precision='day' or extract(day from event_date)=1),
 check (date_precision<>'year' or extract(month from event_date)=1),
 check (time_approximate is null or event_time is not null)
);
create index on events(event_type_id,event_date);
create index on events(place_id);
create table event_sources (
 event_id uuid references events on delete cascade,
 source_record_id uuid references records(id),
 primary key(event_id,source_record_id)
);
create index on event_sources(source_record_id);

create table event_roles (
 role_id text primary key, label_pt text unique not null
);
insert into event_roles values
 ('child','Recém-nascido'),('baptized','Batizando'),('deceased','Falecido'),
 ('spouse_a','Nubente A'),('spouse_b','Nubente B'),
 ('father','Pai'),('mother','Mãe'),('godfather','Padrinho'),('godmother','Madrinha'),
 ('paternal_grandfather','Avô paterno'),('paternal_grandmother','Avó paterna'),
 ('maternal_grandfather','Avô materno'),('maternal_grandmother','Avó materna'),
 ('spouse_a_father','Pai do nubente A'),('spouse_a_mother','Mãe do nubente A'),
 ('spouse_b_father','Pai do nubente B'),('spouse_b_mother','Mãe do nubente B'),
 ('late_wife','Esposa falecida'),('witness','Testemunha'),('informant','Declarante');

create table event_type_roles (
 event_type_id text references event_types, role_id text references event_roles,
 is_main boolean not null, primary key(event_type_id,role_id),
 unique(event_type_id,role_id,is_main)
);
create index on event_type_roles(role_id);
insert into event_type_roles
select event_type_id,role_id,role_id in ('child','baptized','deceased','spouse_a','spouse_b')
from event_types cross join event_roles where
 case event_type_id
 when 'birth' then role_id in ('child','father','mother')
 when 'baptism' then role_id in ('baptized','father','mother','godfather','godmother','witness') or role_id like '%grand%'
 when 'death' then role_id in ('deceased','father','mother','late_wife','informant','witness')
 when 'marriage' then role_id like 'spouse%' or role_id='witness' end;

create table event_participants (
 participant_id uuid primary key default gen_random_uuid(),
 event_id uuid not null, event_type_id text not null,
 person_id uuid references persons(id),
 role_id text not null, is_main boolean not null,
 name_as_written text check(name_as_written ~ '[^[:space:]]'),
 check(person_id is not null or name_as_written is not null),
 foreign key(event_id,event_type_id) references events(event_id,event_type_id) on delete cascade,
 foreign key(event_type_id,role_id,is_main) references event_type_roles(event_type_id,role_id,is_main),
 unique(event_id,role_id,person_id)
);
create index on event_participants(person_id);
create index on event_participants(event_type_id,role_id,is_main);

create table baptism_details (
 event_id uuid primary key, event_type_id text generated always as ('baptism'::text) stored,
 legitimacy_status text,
 foreign key(event_id,event_type_id) references events(event_id,event_type_id) on delete cascade
);
create table marriage_details (
 event_id uuid primary key, event_type_id text generated always as ('marriage'::text) stored,
 dispensations text, regime text,
 foreign key(event_id,event_type_id) references events(event_id,event_type_id) on delete cascade
);
create table death_details (
 event_id uuid primary key, event_type_id text generated always as ('death'::text) stored,
 cause_of_death text, burial_datetime_text text, burial_place_text text,
 foreign key(event_id,event_type_id) references events(event_id,event_type_id) on delete cascade
);

-- Importação pontual. A fonte conserva as transcrições e os atributos por menção.
create temporary table batch86 on commit drop as
select gen_random_uuid() eid,c.record_id rid,r.record_type::text kind,c.event_date dt,
 c.event_date_detail detail,c.event_datetime raw_date,c.place location
from record_content c join records r on r.id=c.record_id
where r.record_type in ('baptism','marriage','death')
and exists(select from record_persons p where p.record_id=r.id and p.role in ('referred','spouse_a','spouse_b'))
union all
select gen_random_uuid(),b.record_id,'birth',
 case when b.birth_datetime ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then b.birth_datetime::date end,
 b.birth_date_detail,b.birth_datetime,b.birth_place
from baptism_record_content b join records r on r.id=b.record_id
where r.record_type='baptism' and (nullif(trim(b.birth_datetime),'') is not null or b.birth_date_detail is not null or nullif(trim(b.birth_place),'') is not null)
and exists(select from record_persons p where p.record_id=r.id and p.role='referred');

insert into events(event_id,event_type_id,event_date,date_precision,qualifier,event_time,time_approximate,date_text,place_text,place_id)
select eid,kind,coalesce((detail->>'anchor')::date,dt),
 coalesce(detail->>'precision',case when dt is not null then 'day' end),
 coalesce(detail->>'qualifier','on'),(detail->>'time')::time,
 case when detail->>'time' is not null then (detail->>'time_approximate')::boolean end,
 raw_date,location,(select (array_agg(distinct m.place_id))[1] from record_field_mentions m
 where m.record_id=rid and m.field_name=case when kind='birth' then 'birth_place' else 'place' end
 and m.place_id is not null having count(distinct m.place_id)=1)
from batch86;
insert into event_sources select eid,rid from batch86;

-- O escrivão pertence à fonte e não implica presença na ocorrência.
create temporary table people86 on commit drop as
select eid,kind,p.person_id,p.name,
 case when p.role<>'referred' then p.role::text
 when kind='birth' then 'child' when kind='baptism' then 'baptized' when kind='death' then 'deceased' end role_id
from batch86 join record_persons p on p.record_id=rid
where p.role<>'scribe' and (kind<>'birth' or p.role in ('referred','father','mother'));
insert into event_participants(event_id,event_type_id,person_id,role_id,is_main,name_as_written)
select eid,kind,person_id,p.role_id,t.is_main,nullif(p.name,'')
from people86 p left join event_type_roles t on t.event_type_id=kind and t.role_id=p.role_id;

insert into baptism_details(event_id,legitimacy_status)
select eid,b.legitimacy_status from batch86 join baptism_record_content b on b.record_id=rid where kind='baptism';
insert into marriage_details(event_id,dispensations,regime)
select eid,m.dispensations,m.regime from batch86 join marriage_record_content m on m.record_id=rid where kind='marriage';
insert into death_details(event_id,cause_of_death,burial_datetime_text,burial_place_text)
select eid,d.cause_of_death,d.burial_datetime,d.burial_place from batch86 join death_record_content d on d.record_id=rid where kind='death';

-- Datas completas do perfil sem ocorrência documental correspondente.
-- vital_source_ids identifica menções sem discriminar qual fato elas comprovam.
with missing as (
 select gen_random_uuid() eid,p.id,v.* from persons p
 cross join lateral (values ('birth',p.birth_date,p.birth_date_detail,p.birth_place,'child'),
 ('death',p.death_date,p.death_date_detail,p.death_place,'deceased')) v(kind,dt,detail,location,role_id)
 where p.merged_into is null and v.dt is not null and not exists
 (select from event_participants a where a.person_id=p.id and a.event_type_id=v.kind and a.is_main)
), added as (
 insert into events(event_id,event_type_id,event_date,date_precision,qualifier,event_time,time_approximate,place_text)
 select eid,kind,dt,coalesce(detail->>'precision','day'),coalesce(detail->>'qualifier','on'),
 (detail->>'time')::time,case when detail->>'time' is not null then (detail->>'time_approximate')::boolean end,location
 from missing returning event_id
)
insert into event_participants(event_id,event_type_id,person_id,role_id,is_main)
select eid,kind,id,role_id,true from missing join added on event_id=eid;

do $$
declare t text;
begin
 if exists(select from events e where not exists(select from event_participants p where p.event_id=e.event_id and is_main))
 then raise exception 'Evento importado sem protagonista'; end if;
 foreach t in array array['event_types','event_roles','event_type_roles','events','event_sources',
 'event_participants','baptism_details','marriage_details','death_details'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public, anon, authenticated',t);
 execute format('grant select, insert, update, delete on public.%I to service_role',t);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
