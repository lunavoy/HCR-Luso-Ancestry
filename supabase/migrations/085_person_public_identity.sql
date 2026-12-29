begin;
alter table public.persons add column if not exists public_id text;
alter table public.persons add column if not exists merged_into uuid references public.persons(id);
create unique index if not exists persons_public_id_unique on public.persons(public_id);
create or replace function public.assign_person_public_id() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if new.public_id is null then
  loop
   new.public_id := upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));
   exit when not exists(select from persons where public_id=new.public_id) and not exists(select from family_people where code=new.public_id);
  end loop;
 end if;
 return new;
end $$;
create or replace trigger persons_public_identity before insert or update on public.persons for each row execute function public.assign_person_public_id();
update public.persons set public_id=null where public_id is null;
alter table public.persons alter column public_id set not null;
do $$
declare r record;
begin
 for r in select c.conrelid::regclass as t,a.attname as col from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
 where c.contype='f' and c.confrelid='public.persons'::regclass and c.conrelid<>'public.persons'::regclass
 loop
 execute format('update %s set %I=$1 where %I=any($2)',r.t,r.col,r.col)
 using '61812959-7f26-58b2-81a1-84a42542d6c4'::uuid,array['b5f131b8-d6b9-535c-b22b-4a623efcfe91','873e3e92-53f5-571c-aa6d-5e62582acaa9']::uuid[];
 end loop;
end $$;
update public.persons set merged_into='61812959-7f26-58b2-81a1-84a42542d6c4' where id in ('b5f131b8-d6b9-535c-b22b-4a623efcfe91','873e3e92-53f5-571c-aa6d-5e62582acaa9');
commit;
