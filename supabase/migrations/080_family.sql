begin;
create function public.family_code() returns text language sql volatile as $$
 select string_agg(substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',1+floor(random()*36)::int,1),'')
 from generate_series(1,8)
$$;
create table public.family_people (
 code text primary key default public.family_code()
   check(code ~ '^[A-Z0-9]{8}$'),
 owner_id uuid references auth.users(id) on delete set null,
 root boolean not null default false,
 deceased boolean not null default false,
 name text not null,
 sex text,
 born text, died text,
 birthplace uuid references public.places,
 deathplace uuid references public.places,
 mother text references public.family_people on delete set null,
 father text references public.family_people on delete set null,
 consent text[] not null default '{}',
 check(not root or not deceased),
 check(mother is distinct from father or mother is null)
);
create unique index family_root on public.family_people(owner_id) where root;
create index family_owner on public.family_people(owner_id);
alter table public.family_people enable row level security;
revoke all on public.family_people from public, anon, authenticated;
grant select, insert, update on public.family_people to service_role;

-- Operação atômica, inclusive quando o GEDCOM traz filhos antes dos pais.
create function public.family_save(actor uuid, person jsonb, links jsonb)
returns text language plpgsql set search_path = public, pg_temp as $$
declare
 result text := person->>'code';
 edge jsonb;
 c text;
 p text;
 slot text;
begin
 perform pg_advisory_xact_lock(hashtext('family_save'));
 if result is null then
   insert into family_people(owner_id,root,name,sex,deceased,born,died,birthplace,deathplace)
   values(actor,coalesce((person->>'root')::boolean,false),person->>'name',person->>'sex',
     coalesce((person->>'deceased')::boolean,false),person->>'born',person->>'died',
     (person->>'birthplace')::uuid,(person->>'deathplace')::uuid)
   on conflict(owner_id) where root do update set owner_id=excluded.owner_id
   returning code into result;
 elsif not exists(select from family_people where code=result and (owner_id=actor or deceased)) then
   raise exception 'Pessoa indisponível';
 end if;
 for edge in select jsonb_array_elements(links) loop
   c := coalesce(edge->>'child',result);
   p := coalesce(edge->>'parent',result);
   slot := edge->>'role';
   if not exists(select from family_people where code=p and (owner_id=actor or deceased))
      or exists(with recursive ancestors(id) as (
        select p union select unnest(array[f.mother,f.father]) from family_people f join ancestors a on a.id=f.code
      ) select from ancestors where id=c) then
     raise exception 'Vínculo inválido';
   end if;
   if exists(select from family_people where code=c and (owner_id=actor or deceased)
      and ((slot='mother' and mother=p) or (slot='father' and father=p))) then
     continue;
   end if;
   update family_people set mother=case when slot='mother' then p else mother end,
     father=case when slot='father' then p else father end
   where code=c and owner_id=actor and
    ((slot='mother' and (mother is null or mother=p)) or (slot='father' and (father is null or father=p)));
   if not found then raise exception 'Vínculo indisponível'; end if;
 end loop;
 return result;
end $$;

create function public.family_graph(actor uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
 with visible as (
   select * from family_people where deceased or owner_id=actor
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'code',f.code,'name',f.name,'sex',f.sex,'deceased',f.deceased,
   'mine',coalesce(f.owner_id=actor,false),'root',f.root,
   'born',f.born,'died',f.died,'birth',b.name,'death',d.name,
   'mother',m.code,'father',a.code,'consent',case when f.root then f.consent end,
   'authorized',case when f.root then array(select u.code from family_people u
      where u.root and u.owner_id is not null and f.code=any(u.consent)) end
 )), '[]') from visible f left join visible m on m.code=f.mother
 left join visible a on a.code=f.father
 left join places b on b.id=f.birthplace left join places d on d.id=f.deathplace
$$;
revoke execute on function public.family_save(uuid,jsonb,jsonb), public.family_graph(uuid) from public,anon,authenticated;
grant execute on function public.family_save(uuid,jsonb,jsonb), public.family_graph(uuid) to service_role;
commit;
