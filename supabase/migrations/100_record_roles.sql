begin;
set local search_path=public,pg_catalog;
set local lock_timeout='5s';
lock table baptism_record_content,marriage_record_content,record_persons in share row exclusive mode;
create table record_role_fields(
 kind text references event_types(event_type_id),field_name text,seq smallint not null,
 role_id text not null,attribute text not null check(attribute in ('name','birth_text','occupation','civil_status','residence','origin')),
 primary key(kind,field_name),unique(kind,seq,attribute),
 foreign key(kind,role_id) references event_type_roles(event_type_id,role_id)
);
insert into record_role_fields values
 ('baptism', 'father_name', 100, 'father', 'name'),
 ('baptism', 'father_origin', 100, 'father', 'origin'),
 ('baptism', 'father_residence', 100, 'father', 'residence'),
 ('baptism', 'father_occupation', 100, 'father', 'occupation'),
 ('baptism', 'father_civil_status', 100, 'father', 'civil_status'),
 ('baptism', 'mother_name', 101, 'mother', 'name'),
 ('baptism', 'mother_origin', 101, 'mother', 'origin'),
 ('baptism', 'mother_residence', 101, 'mother', 'residence'),
 ('baptism', 'mother_occupation', 101, 'mother', 'occupation'),
 ('baptism', 'mother_civil_status', 101, 'mother', 'civil_status'),
 ('baptism', 'paternal_grandfather', 102, 'paternal_grandfather', 'name'),
 ('baptism', 'paternal_grandfather_origin', 102, 'paternal_grandfather', 'origin'),
 ('baptism', 'paternal_grandmother', 103, 'paternal_grandmother', 'name'),
 ('baptism', 'paternal_grandmother_origin', 103, 'paternal_grandmother', 'origin'),
 ('baptism', 'maternal_grandfather', 104, 'maternal_grandfather', 'name'),
 ('baptism', 'maternal_grandfather_origin', 104, 'maternal_grandfather', 'origin'),
 ('baptism', 'maternal_grandmother', 105, 'maternal_grandmother', 'name'),
 ('baptism', 'maternal_grandmother_origin', 105, 'maternal_grandmother', 'origin'),
 ('baptism', 'godfather_name', 106, 'godfather', 'name'),
 ('baptism', 'godfather_civil_status', 106, 'godfather', 'civil_status'),
 ('baptism', 'godmother_name', 107, 'godmother', 'name'),
 ('baptism', 'godmother_civil_status', 107, 'godmother', 'civil_status'),
 ('baptism', 'witness_a', 126, 'witness', 'name'),
 ('baptism', 'witness_a_civil_status', 126, 'witness', 'civil_status'),
 ('baptism', 'witness_b', 127, 'witness', 'name'),
 ('baptism', 'witness_b_civil_status', 127, 'witness', 'civil_status'),
 ('marriage', 'spouse_a_father_name', 122, 'spouse_a_father', 'name'),
 ('marriage', 'spouse_a_mother_name', 123, 'spouse_a_mother', 'name'),
 ('marriage', 'spouse_b_father_name', 124, 'spouse_b_father', 'name'),
 ('marriage', 'spouse_b_mother_name', 125, 'spouse_b_mother', 'name'),
 ('marriage', 'witness_a', 126, 'witness', 'name'),
 ('marriage', 'witness_b', 127, 'witness', 'name'),
 ('marriage', 'spouse_a_birth_date', 1, 'spouse_a', 'birth_text'),
 ('marriage', 'spouse_b_birth_date', 2, 'spouse_b', 'birth_text');
create table record_role_details(
 record_id uuid references records on delete cascade,seq smallint,
 origin text,residence text,occupation text,civil_status text,birth_text text,
 primary key(record_id,seq)
);
alter table record_role_fields enable row level security;
alter table record_role_details enable row level security;
revoke all on record_role_fields,record_role_details from public,anon,authenticated;
grant select on record_role_fields to service_role;
grant select,insert,update,delete on record_role_details to service_role;

create function save_record_roles(rid uuid,k text,patch jsonb,importing boolean default false)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare f record_role_fields%rowtype; v text; previous record_persons%rowtype;
begin
 for f in select * from record_role_fields where kind=k and patch ? field_name loop
  v:=patch->>f.field_name;
  patch:=patch-f.field_name;
  if importing and v is null then continue; end if;
  if f.attribute='name' then
   select * into previous from record_persons where record_id=rid and seq=f.seq;
   if found and (previous.role is distinct from f.role_id or (importing and previous.name is distinct from v)) then
    raise exception 'Divergência na menção % de %',f.field_name,rid using errcode='23514'; end if;
   if nullif(btrim(v),'') is null then
    if importing then raise exception 'Grafia vazia'; end if;
    delete from record_persons where record_id=rid and seq=f.seq;
   else
    insert into record_persons(record_id,seq,role,name) values(rid,f.seq,f.role_id,v)
    on conflict(record_id,seq) do update set name=excluded.name where record_persons.name is distinct from excluded.name;
   end if;
  else
   execute format('insert into record_role_details(record_id,seq,%1$I) values($1,$2,$3)
    on conflict(record_id,seq) do update set %1$I=excluded.%1$I where record_role_details.%1$I is distinct from excluded.%1$I',f.attribute)
    using rid,f.seq,v;
  end if;
 end loop;
 delete from record_role_details where record_id=rid and num_nonnulls(origin,residence,occupation,civil_status,birth_text)=0;
 return patch;
end $$;
revoke all on function save_record_roles(uuid,text,jsonb,boolean) from public,anon,authenticated;
grant execute on function save_record_roles(uuid,text,jsonb,boolean) to service_role;

create view record_role_values with(security_invoker=true) as
 select r.id record_id,f.field_name,case f.attribute when 'name' then p.name else to_jsonb(d)->>f.attribute end as value
 from records r join record_role_fields f on f.kind=r.record_type
 left join record_persons p on p.record_id=r.id and p.seq=f.seq and p.role=f.role_id
 left join record_role_details d on d.record_id=r.id and d.seq=f.seq;
revoke all on record_role_values from public,anon,authenticated;
grant select on record_role_values to service_role;

do $$
begin
 perform save_record_roles(b.record_id,'baptism',to_jsonb(b),true) from baptism_record_content b;
 if exists(select from baptism_record_content b cross join record_role_fields f
  left join record_role_values m on m.record_id=b.record_id and m.field_name=f.field_name
  where f.kind='baptism' and to_jsonb(b)->>f.field_name is not null and (to_jsonb(b)->>f.field_name) is distinct from m.value)
 then raise exception 'Cópia incompleta: baptism'; end if;
end $$;
do $$ begin
 if exists(select from baptism_record_content where additional_people is not null) then
  raise exception 'Pessoas adicionais requerem classificação'; end if;
end $$;
alter table baptism_record_content drop column additional_people, drop column father_name,
 drop column father_origin,
 drop column father_residence,
 drop column father_occupation,
 drop column father_civil_status,
 drop column mother_name,
 drop column mother_origin,
 drop column mother_residence,
 drop column mother_occupation,
 drop column mother_civil_status,
 drop column paternal_grandfather,
 drop column paternal_grandfather_origin,
 drop column paternal_grandmother,
 drop column paternal_grandmother_origin,
 drop column maternal_grandfather,
 drop column maternal_grandfather_origin,
 drop column maternal_grandmother,
 drop column maternal_grandmother_origin,
 drop column godfather_name,
 drop column godfather_civil_status,
 drop column godmother_name,
 drop column godmother_civil_status,
 drop column witness_a,
 drop column witness_a_civil_status,
 drop column witness_b,
 drop column witness_b_civil_status;
create view baptism_record_content_expanded with(security_invoker=true) as
 select b.*,attrs.* from baptism_record_content b cross join lateral
 (select max(value) filter(where field_name='father_name') as father_name,
  max(value) filter(where field_name='father_origin') as father_origin,
  max(value) filter(where field_name='father_residence') as father_residence,
  max(value) filter(where field_name='father_occupation') as father_occupation,
  max(value) filter(where field_name='father_civil_status') as father_civil_status,
  max(value) filter(where field_name='mother_name') as mother_name,
  max(value) filter(where field_name='mother_origin') as mother_origin,
  max(value) filter(where field_name='mother_residence') as mother_residence,
  max(value) filter(where field_name='mother_occupation') as mother_occupation,
  max(value) filter(where field_name='mother_civil_status') as mother_civil_status,
  max(value) filter(where field_name='paternal_grandfather') as paternal_grandfather,
  max(value) filter(where field_name='paternal_grandfather_origin') as paternal_grandfather_origin,
  max(value) filter(where field_name='paternal_grandmother') as paternal_grandmother,
  max(value) filter(where field_name='paternal_grandmother_origin') as paternal_grandmother_origin,
  max(value) filter(where field_name='maternal_grandfather') as maternal_grandfather,
  max(value) filter(where field_name='maternal_grandfather_origin') as maternal_grandfather_origin,
  max(value) filter(where field_name='maternal_grandmother') as maternal_grandmother,
  max(value) filter(where field_name='maternal_grandmother_origin') as maternal_grandmother_origin,
  max(value) filter(where field_name='godfather_name') as godfather_name,
  max(value) filter(where field_name='godfather_civil_status') as godfather_civil_status,
  max(value) filter(where field_name='godmother_name') as godmother_name,
  max(value) filter(where field_name='godmother_civil_status') as godmother_civil_status,
  max(value) filter(where field_name='witness_a') as witness_a,
  max(value) filter(where field_name='witness_a_civil_status') as witness_a_civil_status,
  max(value) filter(where field_name='witness_b') as witness_b,
  max(value) filter(where field_name='witness_b_civil_status') as witness_b_civil_status
  from record_role_values where record_id=b.record_id) attrs;
revoke all on baptism_record_content_expanded from public,anon,authenticated;
grant select on baptism_record_content_expanded to service_role;

do $$
begin
 perform save_record_roles(b.record_id,'marriage',to_jsonb(b),true) from marriage_record_content b;
 if exists(select from marriage_record_content b cross join record_role_fields f
  left join record_role_values m on m.record_id=b.record_id and m.field_name=f.field_name
  where f.kind='marriage' and to_jsonb(b)->>f.field_name is not null and (to_jsonb(b)->>f.field_name) is distinct from m.value)
 then raise exception 'Cópia incompleta: marriage'; end if;
end $$;
alter table marriage_record_content drop column spouse_a_father_name,
 drop column spouse_a_mother_name,
 drop column spouse_b_father_name,
 drop column spouse_b_mother_name,
 drop column witness_a,
 drop column witness_b,
 drop column spouse_a_birth_date,
 drop column spouse_b_birth_date;
create view marriage_record_content_expanded with(security_invoker=true) as
 select b.*,attrs.* from marriage_record_content b cross join lateral
 (select max(value) filter(where field_name='spouse_a_father_name') as spouse_a_father_name,
  max(value) filter(where field_name='spouse_a_mother_name') as spouse_a_mother_name,
  max(value) filter(where field_name='spouse_b_father_name') as spouse_b_father_name,
  max(value) filter(where field_name='spouse_b_mother_name') as spouse_b_mother_name,
  max(value) filter(where field_name='witness_a') as witness_a,
  max(value) filter(where field_name='witness_b') as witness_b,
  max(value) filter(where field_name='spouse_a_birth_date') as spouse_a_birth_date,
  max(value) filter(where field_name='spouse_b_birth_date') as spouse_b_birth_date
  from record_role_values where record_id=b.record_id) attrs;
revoke all on marriage_record_content_expanded from public,anon,authenticated;
grant select on marriage_record_content_expanded to service_role;
create or replace function public.save_record_event(
 rid uuid, kind text, common_fields jsonb, specific_fields jsonb,
 subjects jsonb, verified boolean, replace_subjects boolean,
 added_mentions jsonb, removed_mentions uuid[]
) returns void language plpgsql security invoker set search_path=public,pg_catalog as $$
declare t text; patch jsonb; cols text; vals text; assignments text; changed text; item jsonb;
 n smallint; pid uuid; written text; expected text;
begin
 perform 1 from records where id=rid and record_type=kind for update;
 if not found or kind not in ('baptism','death','marriage') then
  raise exception 'Tipo de registro inválido ou alterado' using errcode='23514'; end if;

 insert into record_field_mentions(record_id,group_key,field_name,line_id,token_start,token_end,char_start,char_end,text,seq)
 select rid,m.group_key,m.field_name,m.line_id,m.token_start,m.token_end,m.char_start,m.char_end,m.text,m.seq
 from jsonb_populate_recordset(null::record_field_mentions,added_mentions) m;
 delete from record_field_mentions where record_id=rid and id=any(removed_mentions);

 specific_fields:=save_record_roles(rid,kind,specific_fields);
 common_fields:=common_fields || jsonb_build_object('source','human','is_verified',
  verified or coalesce((select is_verified from record_content where record_id=rid),false));
 foreach t in array array['record_content',kind||'_record_content'] loop
  patch:=case when t='record_content' then common_fields else specific_fields end;
  if patch='{}' then
   if t<>'record_content' and (exists(select from record_role_details where record_id=rid) or exists(select from record_persons where record_id=rid and seq>=100)) then
    execute format('insert into public.%I(record_id) values($1) on conflict(record_id) do nothing',t) using rid;
   end if;
   continue;
  end if;
  if patch ?| array['id','record_id','created_at','updated_at'] then
   raise exception 'Coluna protegida' using errcode='23514'; end if;
  -- Identificadores escapados, valores convertidos pelo próprio tipo da tabela.
  select string_agg(format('%I',k),',' order by k),string_agg(format('x.%I',k),',' order by k),
   string_agg(format('%I=excluded.%I',k,k),',' order by k)
   ,string_agg(format('%I.%I is distinct from excluded.%I',t,k,k),' or ')
   into cols,vals,assignments,changed from jsonb_object_keys(patch) k;
  execute format('insert into public.%I(record_id,%s) select $1,%s
    from jsonb_populate_record(null::public.%I,$2) x on conflict(record_id) do update set %s where %s',
    t,cols,vals,t,assignments,changed) using rid,patch;
 end loop;
 for item in select value from jsonb_array_elements(subjects) loop
  n:=(item->>'seq')::smallint;
  expected:=case when kind='marriage' then case n when 1 then 'spouse_a' when 2 then 'spouse_b' end
   when n=1 then 'referred' end;
  if expected is null or expected is distinct from item->>'role' then
   raise exception 'Papel incompatível com o registro' using errcode='23514'; end if;
  written:=nullif(trim(item->>'name'),'');
  if written is null then
   delete from record_persons where record_id=rid and seq=n and role=expected;
   continue;
  end if;
  select person_id into pid from record_persons where record_id=rid and seq=n and role=expected;
  if not found then
   pid:=(item->>'new_id')::uuid;
   insert into persons(id,name) values(pid,written) on conflict(id) do nothing;
   insert into record_persons(record_id,seq,name,role,person_id) values(rid,n,written,expected,pid);
  else
   update record_persons set name=written where record_id=rid and seq=n and name is distinct from written;
  end if;
 end loop;
 if replace_subjects then
  delete from record_persons p where record_id=rid and role in ('referred','spouse_a','spouse_b')
   and not exists(select from jsonb_array_elements(subjects) j where (j->>'seq')::smallint=p.seq);
 end if;
end $$;
revoke all on function public.save_record_event(uuid,text,jsonb,jsonb,jsonb,boolean,boolean,jsonb,uuid[]) from public,anon,authenticated;
grant execute on function public.save_record_event(uuid,text,jsonb,jsonb,jsonb,boolean,boolean,jsonb,uuid[]) to service_role;
notify pgrst,'reload schema';
commit;
