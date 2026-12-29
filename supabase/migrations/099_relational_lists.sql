begin;
set local search_path=public,pg_catalog;
set local lock_timeout='5s';
-- Cada item possui chave, ordem e vínculo com seu proprietário. As listas são montadas só na leitura.

create table place_aliases (
 place_id uuid references places(id) on delete cascade,
 position integer check(position>0),
 value text not null check(btrim(value)<>''),
 primary key(place_id,position), unique(place_id,value)
);
create index on place_aliases(value);
alter table place_aliases enable row level security;
revoke all on place_aliases from public,anon,authenticated;
grant select,insert,update,delete on place_aliases to service_role;
insert into place_aliases select id,n,v from places cross join lateral unnest(aliases) with ordinality a(v,n);

create table scribe_aliases (
 scribe_id uuid references scribes(id) on delete cascade,
 position integer check(position>0),
 value text not null check(btrim(value)<>''),
 primary key(scribe_id,position), unique(scribe_id,value)
);
create index on scribe_aliases(value);
alter table scribe_aliases enable row level security;
revoke all on scribe_aliases from public,anon,authenticated;
grant select,insert,update,delete on scribe_aliases to service_role;
insert into scribe_aliases select id,n,v from scribes cross join lateral unnest(aliases) with ordinality a(v,n);

create table worker_job_kinds (
 worker_id text references ai_workers(id) on delete cascade,
 position integer check(position>0),
 value text not null check(btrim(value)<>''),
 primary key(worker_id,position), unique(worker_id,value)
);
create index on worker_job_kinds(value);
alter table worker_job_kinds enable row level security;
revoke all on worker_job_kinds from public,anon,authenticated;
grant select,insert,update,delete on worker_job_kinds to service_role;
insert into worker_job_kinds select id,n,v from ai_workers cross join lateral unnest(kinds) with ordinality a(v,n);

create table researcher_interests (
 user_id uuid references workspace_profiles(user_id) on delete cascade,
 position integer check(position>0 and position<=12),
 value text not null check(btrim(value)<>''),
 primary key(user_id,position), unique(user_id,value)
);
create index on researcher_interests(value);
alter table researcher_interests enable row level security;
revoke all on researcher_interests from public,anon,authenticated;
grant select,insert,update,delete on researcher_interests to service_role;
insert into researcher_interests select user_id,n,v from workspace_profiles cross join lateral unnest(researcher_interests) with ordinality a(v,n);

create table researcher_featured_achievements (
 user_id uuid references workspace_profiles(user_id) on delete cascade,
 position integer check(position>0 and position<=4),
 value text not null check(btrim(value)<>''),
 primary key(user_id,position), unique(user_id,value)
);
create index on researcher_featured_achievements(value);
alter table researcher_featured_achievements enable row level security;
revoke all on researcher_featured_achievements from public,anon,authenticated;
grant select,insert,update,delete on researcher_featured_achievements to service_role;
insert into researcher_featured_achievements select user_id,n,v from workspace_profiles cross join lateral unnest(researcher_featured_achievements) with ordinality a(v,n);

create table heraldry_predecessors (
 place_id uuid references place_heraldry(place_id) on delete cascade,
 position integer check(position>0),
 value text not null check(btrim(value)<>''),
 primary key(place_id,position), unique(place_id,value)
);
create index on heraldry_predecessors(value);
alter table heraldry_predecessors enable row level security;
revoke all on heraldry_predecessors from public,anon,authenticated;
grant select,insert,update,delete on heraldry_predecessors to service_role;
insert into heraldry_predecessors select place_id,n,v from place_heraldry cross join lateral unnest(merged_from) with ordinality a(v,n);

create table discussion_tags (
 discussion_id uuid references community_discussions(id) on delete cascade,
 position integer check(position>0 and position<=6),
 value text not null check(btrim(value)<>''),
 primary key(discussion_id,position), unique(discussion_id,value)
);
create index on discussion_tags(value);
alter table discussion_tags enable row level security;
revoke all on discussion_tags from public,anon,authenticated;
grant select,insert,update,delete on discussion_tags to service_role;
insert into discussion_tags select id,n,v from community_discussions cross join lateral unnest(tags) with ordinality a(v,n);

create table family_consents (
 owner_code text references family_people(code) on delete cascade,
 position integer check(position>0),
 value text not null check(btrim(value)<>'') references family_people(code) on delete cascade,
 primary key(owner_code,position), unique(owner_code,value)
);
create index on family_consents(value);
alter table family_consents enable row level security;
revoke all on family_consents from public,anon,authenticated;
grant select,insert,update,delete on family_consents to service_role;
insert into family_consents select code,n,v from family_people cross join lateral unnest(consent) with ordinality a(v,n);
create or replace view public.community_discussion_cards with (security_invoker = true) as
select d.id, d.author_id, d.category_key, c.name as category_name, d.title, d.body, array(select value from public.discussion_tags where discussion_id=d.id order by position) as tags,
  d.created_at, d.closed_at, d.hidden_at, d.document_id, d.page_id, d.record_id, d.place_id,
  d.person_id, d.relationship_id, d.researcher_id, d.source_removed,
  case when not solution.hidden and solution.source_visible then solution.id end as accepted_reply_id,
  counts.reply_count,
  case when not solution.hidden and solution.source_visible then 'answered'
       when counts.reply_count > 0 then 'discussion' else 'unanswered' end as status
from public.community_discussions d
join public.community_categories c on c.key = d.category_key
left join public.community_visible_replies solution on solution.id = d.accepted_reply_id
cross join lateral (
  select count(*)::int as reply_count from public.community_visible_replies r
  where r.discussion_id = d.id and r.parent_id is null and not r.hidden and r.source_visible
) counts
where not d.source_removed and public.community_document_visible(d.document_id);

create or replace function public.community_create_discussion(p_user uuid, p_request uuid, p_payload jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  found_id uuid;
  new_id uuid;
  book uuid := (p_payload->>'document_id')::uuid;
  page uuid := (p_payload->>'page_id')::uuid;
  record_ref uuid := (p_payload->>'record_id')::uuid;
  relationship_ref uuid := (p_payload->>'relationship_id')::uuid;
begin
  select id into found_id from public.community_discussions where author_id = p_user and request_id = p_request;
  if found_id is not null then return found_id; end if;
  if not public.community_document_visible(book) then
    raise exception using errcode = 'P0002', message = 'Referência documental indisponível.';
  end if;
  if (page is not null and not exists (select 1 from public.images where id = page and document_id = book))
    or (record_ref is not null and not exists (select 1 from public.records where id = record_ref and document_id = book))
    or (relationship_ref is not null and not exists (
      select 1 from public.relationship_assertions a join public.records r on r.id = a.record_id
      where a.relationship_id = relationship_ref and r.document_id = book
    )) then
    raise exception using errcode = '23514', message = 'As referências precisam pertencer ao mesmo livro.';
  end if;

  insert into public.community_discussions(
    author_id, request_id, category_key, title, body, document_id, page_id, record_id,
    place_id, person_id, relationship_id, researcher_id
  ) values (
    p_user, p_request, p_payload->>'category_key', p_payload->>'title', p_payload->>'body',
    book, page, record_ref,
    (p_payload->>'place_id')::uuid, (p_payload->>'person_id')::uuid, relationship_ref, (p_payload->>'researcher_id')::uuid
  ) on conflict (author_id, request_id) do nothing returning id into new_id;
  if new_id is not null then
    insert into public.discussion_tags select new_id,n,v from jsonb_array_elements_text(p_payload->'tags') with ordinality a(v,n);
    insert into public.community_follows (discussion_id, user_id) values (new_id, p_user) on conflict do nothing;
    return new_id;
  end if;
  select id into found_id from public.community_discussions where author_id = p_user and request_id = p_request;
  return found_id;
end;
$$;

create or replace function public.family_graph(actor uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
 with visible as (
   select * from family_people where deceased or owner_id=actor
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'code',f.code,'name',f.name,'sex',f.sex,'deceased',f.deceased,
   'mine',coalesce(f.owner_id=actor,false),'root',f.root,
   'born',f.born,'died',f.died,'birth',b.name,'death',d.name,
   'mother',m.code,'father',a.code,'consent',case when f.root then array(select value from family_consents where owner_code=f.code order by position) end,
   'authorized',case when f.root then array(select u.code from family_people u
      where u.root and u.owner_id is not null and exists(select from family_consents where owner_code=u.code and value=f.code)) end
 )), '[]') from visible f left join visible m on m.code=f.mother
 left join visible a on a.code=f.father
 left join places b on b.id=f.birthplace left join places d on d.id=f.deathplace
$$;

create function set_family_consents(actor uuid,codes text[]) returns void language plpgsql
security invoker set search_path=public,pg_catalog as $$
declare root_code text;
begin
 select code into strict root_code from family_people where owner_id=actor and root for update;
 delete from family_consents where owner_code=root_code;
 insert into family_consents select root_code,n,v from unnest(codes) with ordinality a(v,n);
end $$;
revoke all on function set_family_consents(uuid,text[]) from public,anon,authenticated;
grant execute on function set_family_consents(uuid,text[]) to service_role;
alter table places drop column aliases restrict;
alter table scribes drop column aliases restrict;
alter table ai_workers drop column kinds restrict;
alter table workspace_profiles drop column researcher_interests restrict;
alter table workspace_profiles drop column researcher_featured_achievements restrict;
alter table place_heraldry drop column merged_from restrict;
alter table community_discussions drop column tags restrict;
alter table family_people drop column consent restrict;

create view places_expanded with(security_invoker=true) as
 select base.*, array(select value from place_aliases where place_id=base.id order by position) as aliases
 from places base;
revoke all on places_expanded from public,anon,authenticated;
grant select on places_expanded to service_role;

create view scribes_expanded with(security_invoker=true) as
 select base.*, array(select value from scribe_aliases where scribe_id=base.id order by position) as aliases
 from scribes base;
revoke all on scribes_expanded from public,anon,authenticated;
grant select on scribes_expanded to service_role;

create view ai_workers_expanded with(security_invoker=true) as
 select base.*, array(select value from worker_job_kinds where worker_id=base.id order by position) as kinds
 from ai_workers base;
revoke all on ai_workers_expanded from public,anon,authenticated;
grant select on ai_workers_expanded to service_role;

create view workspace_profiles_expanded with(security_invoker=true) as
 select base.*, array(select value from researcher_interests where user_id=base.user_id order by position) as researcher_interests, array(select value from researcher_featured_achievements where user_id=base.user_id order by position) as researcher_featured_achievements
 from workspace_profiles base;
revoke all on workspace_profiles_expanded from public,anon,authenticated;
grant select on workspace_profiles_expanded to service_role;

create view place_heraldry_expanded with(security_invoker=true) as
 select base.*, array(select value from heraldry_predecessors where place_id=base.place_id order by position) as merged_from
 from place_heraldry base;
revoke all on place_heraldry_expanded from public,anon,authenticated;
grant select on place_heraldry_expanded to service_role;

create view community_discussions_expanded with(security_invoker=true) as
 select base.*, array(select value from discussion_tags where discussion_id=base.id order by position) as tags
 from community_discussions base;
revoke all on community_discussions_expanded from public,anon,authenticated;
grant select on community_discussions_expanded to service_role;

create view family_people_expanded with(security_invoker=true) as
 select base.*, array(select value from family_consents where owner_code=base.code order by position) as consent
 from family_people base;
revoke all on family_people_expanded from public,anon,authenticated;
grant select on family_people_expanded to service_role;

-- As tabelas permitidas são definidas abaixo. Os valores usam parâmetros tipados.
create function save_list_owner(target text, owner_key text, payload jsonb) returns setof jsonb
language plpgsql security invoker set search_path=public,pg_catalog as $$
declare pk text; typ text; lists text[]; vals jsonb; k text; child text; fk text;
 cols text; fields text; assignments text; patch jsonb; row_key text;
begin
 case target
 when 'places','scribes' then pk:='id';typ:='uuid';lists:=array['aliases'];
 when 'ai_workers' then pk:='id';typ:='text';lists:=array['kinds'];
 when 'workspace_profiles' then pk:='user_id';typ:='uuid';lists:=array['researcher_interests','researcher_featured_achievements'];
 when 'place_heraldry' then pk:='place_id';typ:='uuid';lists:=array['merged_from'];
 else raise exception 'Tabela inválida' using errcode='23514'; end case;
 patch:=payload-lists;
 if patch ? pk and target not in ('ai_workers','place_heraldry') then
  raise exception 'Chave não editável' using errcode='23514'; end if;
 select string_agg(format('%I',c),',' order by c),string_agg(format('x.%I',c),',' order by c),
 string_agg(format('%I=x.%I',c,c),',' order by c)
 into cols,fields,assignments from jsonb_object_keys(patch) c;
 if target in ('ai_workers','place_heraldry') then
  select string_agg(format('%I=excluded.%I',c,c),',') into assignments from jsonb_object_keys(patch) c where c<>pk;
  execute format('insert into public.%I(%s) select %s from jsonb_populate_record(null::public.%I,$1) x
  on conflict(%I) do update set %s returning %I::text',target,cols,fields,target,pk,assignments,pk)
  into row_key using patch;
 elsif owner_key is null and target in ('places','scribes') then
  execute format('insert into public.%I(%s) select %s from jsonb_populate_record(null::public.%I,$1) x returning %I::text',
  target,cols,fields,target,pk) into row_key using patch;
 elsif assignments is not null then
  execute format('update public.%I t set %s from jsonb_populate_record(null::public.%I,$1) x
   where t.%I=$2::%s returning t.%I::text',target,assignments,target,pk,typ,pk) into row_key using patch,owner_key;
 else
  execute format('select %I::text from public.%I where %I=$1::%s for update',pk,target,pk,typ) into row_key using owner_key;
 end if;
 if row_key is null then return; end if;
 foreach k in array lists loop
  if not payload ? k then continue; end if;
  vals:=nullif(payload->k,'null'::jsonb);
  if exists(select from jsonb_array_elements(vals) el where jsonb_typeof(el)<>'string') then
   raise exception 'Esperava lista de textos' using errcode='23514'; end if;
  case target
  when 'places' then child:='place_aliases';fk:='place_id';
  when 'scribes' then child:='scribe_aliases';fk:='scribe_id';
  when 'place_heraldry' then child:='heraldry_predecessors';fk:='place_id';
  when 'ai_workers' then child:='worker_job_kinds';fk:='worker_id';
  when 'workspace_profiles' then child:=k;fk:='user_id';
  end case;
  execute format('delete from public.%I where %I=$1::%s',child,fk,typ) using row_key;
  execute format('insert into public.%I select $1::%s,n,v from jsonb_array_elements_text($2) with ordinality a(v,n)',
   child,typ) using row_key,vals;
 end loop;
 return query execute format('select to_jsonb(t) from public.%I t where %I=$1::%s',target||'_expanded',pk,typ) using row_key;
end $$;
revoke all on function save_list_owner(text,text,jsonb) from public,anon,authenticated;
grant execute on function save_list_owner(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
