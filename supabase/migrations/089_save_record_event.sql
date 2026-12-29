begin;
-- Uma única transação para o formulário, as menções e os protagonistas.
create function public.save_record_event(
 rid uuid, kind text, common_fields jsonb, specific_fields jsonb,
 subjects jsonb, verified boolean, replace_subjects boolean,
 added_mentions jsonb, removed_mentions uuid[]
) returns void language plpgsql security invoker set search_path=public,pg_catalog as $$
declare t text; patch jsonb; cols text; vals text; assignments text; item jsonb;
 n smallint; pid uuid; written text; expected text;
begin
 perform 1 from records where id=rid and record_type=kind for update;
 if not found or kind not in ('baptism','death','marriage') then
  raise exception 'Tipo de registro inválido ou alterado' using errcode='23514'; end if;

 insert into record_field_mentions(record_id,group_key,field_name,line_id,token_start,token_end,char_start,char_end,text,seq)
 select rid,m.group_key,m.field_name,m.line_id,m.token_start,m.token_end,m.char_start,m.char_end,m.text,m.seq
 from jsonb_populate_recordset(null::record_field_mentions,added_mentions) m;
 delete from record_field_mentions where record_id=rid and id=any(removed_mentions);

 common_fields:=common_fields || jsonb_build_object('source','human','is_verified',
  verified or coalesce((select is_verified from record_content where record_id=rid),false));
 foreach t in array array['record_content',kind||'_record_content'] loop
  patch:=case when t='record_content' then common_fields else specific_fields end;
  if patch='{}' then continue; end if;
  if patch ?| array['id','record_id','created_at','updated_at'] then
   raise exception 'Coluna protegida' using errcode='23514'; end if;
  -- Identificadores escapados, valores convertidos pelo próprio tipo da tabela.
  select string_agg(format('%I',k),',' order by k),string_agg(format('x.%I',k),',' order by k),
   string_agg(format('%I=excluded.%I',k,k),',' order by k)
   into cols,vals,assignments from jsonb_object_keys(patch) k;
  execute format('insert into public.%I(record_id,%s) select $1,%s
    from jsonb_populate_record(null::public.%I,$2) x on conflict(record_id) do update set %s',
    t,cols,vals,t,assignments) using rid,patch;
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
