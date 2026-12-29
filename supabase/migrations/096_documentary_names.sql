begin;
set local search_path=public,pg_catalog;
set local lock_timeout='5s';
alter table personal_links add column link_id uuid default gen_random_uuid() primary key;

-- Uma grafia de pesquisa não constitui evidência de uso num documento.
create table name_standards (
 name_kind text check(name_kind in ('given','surname','connector','title')),
 standard_key text,
 standard_name text not null check(length(btrim(standard_name)) between 1 and 80),
 primary key(name_kind,standard_key)
);
alter table name_standards enable row level security;
revoke all on name_standards from public,anon,authenticated;
grant select,insert,update on name_standards to service_role;
insert into name_standards
 select 'given',key,name from given_name_standards union
 select 'surname',key,name from surname_standards union
 select distinct name_kind,standard_key,standard_name from person_name_variant_catalog
 where name_kind in ('connector','title');

drop trigger link_name_standard on person_name_variants;
drop function link_name_standard();
alter table person_name_variants add foreign key(name_kind,standard_key)
 references name_standards(name_kind,standard_key) on update cascade;
create or replace view person_name_variant_catalog with(security_invoker=true) as
 select v.name_kind,v.variant_key,v.variant,v.standard_key,s.standard_name
 from person_name_variants v join name_standards s using(name_kind,standard_key);
alter table person_name_variants drop column given_standard_key,drop column surname_standard_key,
 drop column standard_name;
-- Os dois catálogos originais estão integralmente representados pela nova chave composta.
drop table given_name_standards,surname_standards restrict;
create view given_name_standards with(security_invoker=true) as
 select standard_key as key,standard_name as name from name_standards where name_kind='given';
create view surname_standards with(security_invoker=true) as
 select standard_key as key,standard_name as name from name_standards where name_kind='surname';
insert into person_name_variants(name_kind,variant_key,variant,standard_key)
 values ('given','luísa','Luísa','luisa'),('given','luíza','Luíza','luisa')
 on conflict(name_kind,variant_key) do nothing;

create function save_name_spelling(p_kind text,p_variant text,p_key text,p_standard text,p_replace boolean)
returns setof person_name_variant_catalog language plpgsql security invoker set search_path=public,pg_catalog as $$
declare sk text:=person_name_key(p_standard);
begin
 if p_key not in (normalize(lower(p_variant),NFC),person_name_key(p_variant)) then
  raise exception 'Chave de grafia incompatível' using errcode='23514';
 end if;
 insert into name_standards values(p_kind,sk,p_standard) on conflict do nothing;
 if not exists(select from name_standards where name_kind=p_kind and standard_key=sk and standard_name=p_standard) then
  raise exception 'A forma padrão existente deve ser editada no catálogo' using errcode='23514';
 end if;
 if p_replace then
  insert into person_name_variants(name_kind,variant_key,variant,standard_key) values(p_kind,p_key,p_variant,sk)
  on conflict(name_kind,variant_key) do update set variant=excluded.variant,standard_key=excluded.standard_key;
 else
  insert into person_name_variants(name_kind,variant_key,variant,standard_key) values(p_kind,p_key,p_variant,sk);
 end if;
 return query select * from person_name_variant_catalog where name_kind=p_kind and variant_key=p_key;
end $$;
revoke all on function save_name_spelling(text,text,text,text,boolean) from public,anon,authenticated;
grant execute on function save_name_spelling(text,text,text,text,boolean) to service_role;

-- A posição é relativa à menção, inclusive quando person_id é desconhecido.
create table documentary_name_parts (
 mention_id uuid references record_persons(id) on delete cascade,
 position integer check(position>0),
 written text not null check(btrim(written)<>''),
 primary key(mention_id,position)
);
create index on documentary_name_parts(person_name_key(written));
alter table documentary_name_parts enable row level security;
revoke all on documentary_name_parts from public,anon,authenticated;
grant select,insert,delete on documentary_name_parts to service_role;

create function document_name_tokens(raw_name text) returns table(written text,ordinal integer)
language sql immutable strict set search_path=pg_catalog as $$
 select m[1],n::integer from regexp_matches(
 regexp_replace(raw_name,'(?<=[[:alpha:]])_[[:space:]]*(?=[[:alpha:]])','','g'),
 '[[:alpha:]]+(?:[-’''][[:alpha:]]+)*[’''°.]*','g') with ordinality as t(m,n)
$$;
create function refresh_documentary_name() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
 delete from documentary_name_parts where mention_id=new.id;
 insert into documentary_name_parts(mention_id,written,position)
 select new.id,t.* from document_name_tokens(new.name) t;
 return null;
end $$;
revoke all on function document_name_tokens(text),refresh_documentary_name() from public,anon,authenticated;
grant execute on function document_name_tokens(text) to service_role;
create trigger refresh_documentary_name after insert or update of name on record_persons
 for each row execute function refresh_documentary_name();
insert into documentary_name_parts(mention_id,written,position)
 select p.id,t.* from record_persons p cross join lateral document_name_tokens(p.name) t;

create view documentary_names with(security_invoker=true) as
 select p.record_id,p.person_id,d.mention_id,d.position,d.written,s.name_kind,s.standard_key,s.standard_name
 from documentary_name_parts d join record_persons p on p.id=d.mention_id
 left join person_name_parts chosen on chosen.person_id=p.person_id and chosen.position=d.position and chosen.written=d.written
 left join lateral (
  select min(v.name_kind) name_kind,min(v.standard_key) standard_key,min(v.standard_name) standard_name
  from person_name_variant_catalog v
  where (chosen.name_kind is null or chosen.name_kind=v.name_kind)
   and (v.name_kind<>'title' or d.position=1)
   and (person_name_key(v.variant)=person_name_key(d.written) or v.standard_key=person_name_key(d.written))
  having count(distinct (v.name_kind,v.standard_key))=1
 ) s on true;
create view documentary_name_search with(security_invoker=true) as
 select p.id,p.person_id,p.record_id,p.name,
 person_name_key(string_agg(coalesce(d.standard_name,d.written),' ' order by d.position)) as search_name
 from record_persons p join documentary_names d on d.mention_id=p.id group by p.id;
revoke all on documentary_names,documentary_name_search,given_name_standards,surname_standards from public,anon,authenticated;
grant select on documentary_names,documentary_name_search,given_name_standards,surname_standards to service_role;
notify pgrst,'reload schema';
commit;
