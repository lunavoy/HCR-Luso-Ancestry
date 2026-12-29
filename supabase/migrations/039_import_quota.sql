-- IMP-05 (antes IMP-06): autoria e quota transacional de importações globais.
-- Aplicar após 030 e 032 pelo SQL Editor do Supabase.
begin;

create table if not exists public.document_import_owners (
  document_id uuid primary key references public.documents(id) on delete cascade,
  user_id uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists document_import_owners_user_idx
  on public.document_import_owners(user_id, created_at);

alter table public.document_import_owners enable row level security;
revoke all on public.document_import_owners from public, anon, authenticated;
grant select, insert on public.document_import_owners to service_role;

create or replace function public.import_quota_status(p_user_id uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with progress as (
    select o.document_id,
      count(l.id)::bigint as total_lines,
      count(l.id) filter (where l.is_verified)::bigint as verified_lines
    from public.document_import_owners o
    left join public.images i on i.document_id=o.document_id
    left join public.face_captures c on c.image_id=i.id
    left join public.regions z on z.capture_id=c.id
    left join public.lines l on l.region_id=z.id
    where o.user_id=p_user_id
    group by o.document_id
  )
  select jsonb_build_object(
    'active_count', count(*) filter (
      where total_lines=0 or verified_lines::numeric / total_lines < 0.60
    ),
    'books', coalesce(jsonb_agg(jsonb_build_object(
      'document_id',document_id,'total_lines',total_lines,
      'verified_lines',verified_lines,
      'percent',case when total_lines=0 then 0
        else round(verified_lines::numeric*100/total_lines,1) end,
      'unlocks_next',total_lines>0 and verified_lines::numeric / total_lines >= 0.60
    )), '[]'::jsonb)
  ) from progress
$$;
revoke all on function public.import_quota_status(uuid) from public, anon, authenticated;
grant execute on function public.import_quota_status(uuid) to service_role;

create or replace function public.confirm_digitarq_import(
  p_document jsonb, p_provenance jsonb, p_pages jsonb, p_importer uuid, p_is_admin boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  a public.archives; f public.archival_funds; s public.archival_series;
  d public.documents; im public.images; pg jsonb;
  leaf uuid; face uuid; place uuid;
  found_ids text[]; wanted_ids text[];
begin
  if p_importer is null then
    raise exception using errcode='22023', message='Importer is required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('import-quota:' || p_importer::text, 0));
  if not coalesce(p_is_admin, false) and (
    select count(*) from public.document_import_owners o
    left join lateral (
      select count(l.id)::numeric as total,
        count(l.id) filter (where l.is_verified)::numeric as verified
      from public.images i
      join public.face_captures c on c.image_id=i.id
      join public.regions z on z.capture_id=c.id
      join public.lines l on l.region_id=z.id
      where i.document_id=o.document_id
    ) p on true
    where o.user_id=p_importer and
      (p.total=0 or p.verified/p.total < 0.60)
  ) >= 1 then
    raise exception using errcode='P0001', message='IMPORT_QUOTA_REACHED';
  end if;
  if jsonb_typeof(p_pages) is distinct from 'array' or jsonb_array_length(p_pages) = 0
     or p_document->>'provider' is distinct from 'digitarq'
     or coalesce(p_document->>'external_id', '') !~ '^[0-9a-f]{32}$' then
    raise exception using errcode='22023', message='Invalid import';
  end if;
  place := (p_document->'metadata'->>'place_id')::uuid;
  perform 1 from public.places where id=place and kind in ('freguesia','freguesia_atual') for share;
  if not found then raise exception using errcode='22023', message='Invalid parish'; end if;
  if exists (select 1 from jsonb_array_elements(p_pages) x
             where coalesce(x->>'external_page_id','') !~ '^[0-9]+$'
                or x->>'source_url' is distinct from
                   'https://digitarq.arquivos.pt/rdigital/dissemination?fileId=' || (x->>'external_page_id')) then
    raise exception using errcode='22023', message='Invalid image source';
  end if;
  select array_agg(x->>'external_page_id' order by x->>'external_page_id')
    into wanted_ids from jsonb_array_elements(p_pages) x;
  if (select count(distinct x->>'external_page_id') from jsonb_array_elements(p_pages) x) <> jsonb_array_length(p_pages)
     or (select count(distinct (x->>'digital_order')::int) from jsonb_array_elements(p_pages) x) <> jsonb_array_length(p_pages) then
    raise exception using errcode='22023', message='Duplicate images';
  end if;
  -- Serializa a mesma identidade entre processos/servidores; Ã­ndice cobre outras escritas.
  perform pg_advisory_xact_lock(hashtextextended('digitarq:' || (p_document->>'external_id'),0));
  select * into d from public.documents where provider='digitarq'
    and external_id=p_document->>'external_id' for update;
  if d.id is not null then
    if d.collection_id is distinct from (p_document->>'collection_id')::uuid then
      raise exception 'IMPORT_CONFLICT';
    end if;
    select array_agg(external_page_id order by external_page_id) into found_ids
      from public.images where document_id=d.id;
    if found_ids is not null and found_ids is distinct from wanted_ids then
      raise exception 'IMPORT_CONFLICT';
    end if;
    -- RepetiÃ§Ã£o da mesma confirmaÃ§Ã£o retorna IDs existentes, sem sobrescrever curadoria.
    if found_ids is not null then
      return jsonb_build_object('document',to_jsonb(d),'series',
        (select to_jsonb(v) from public.archival_series v where id=d.archival_series_id),
        'pages',(select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('capture_id',
          (select c.id from public.face_captures c where c.image_id=i.id order by c.is_primary desc,c.created_at limit 1))
          order by i.digital_order),'[]'::jsonb) from public.images i where i.document_id=d.id));
    end if;
  end if;
  insert into public.archives(code,country_code,name,portal_url,oai_base_url,oai_set_spec)
    values(p_provenance->'archive'->>'code',p_provenance->'archive'->>'country_code',
      p_provenance->'archive'->>'name','https://digitarq.arquivos.pt',
      'https://digitarq.arquivos.pt/oai',p_provenance->'archive'->>'code')
    on conflict(code) do update set name=excluded.name returning * into a;
  insert into public.archival_funds(archive_id,group_code,code,title,external_id,source_url,place_id)
    values(a.id,p_provenance->'fund'->>'group_code',p_provenance->'fund'->>'code',
      p_provenance->'fund'->>'title',p_provenance->'fund'->>'external_id',
      p_provenance->'fund'->>'source_url',place)
    on conflict(archive_id,group_code,code) do update set title=excluded.title,
      external_id=excluded.external_id,source_url=excluded.source_url,place_id=excluded.place_id returning * into f;
  insert into public.archival_series(fund_id,code,title,external_id,source_url,record_type)
    values(f.id,p_provenance->'series'->>'code',p_provenance->'series'->>'title',
      p_provenance->'series'->>'external_id',p_provenance->'series'->>'source_url',p_provenance->'series'->>'record_type')
    on conflict(fund_id,code) do update set title=excluded.title,external_id=excluded.external_id,
      source_url=excluded.source_url,record_type=excluded.record_type returning * into s;
  if d.id is null then
    insert into public.documents(collection_id,title,source_url,source_reference,external_id,provider,unit_code,metadata,archival_series_id)
      values((p_document->>'collection_id')::uuid,p_document->>'title',p_document->>'source_url',
        p_document->>'source_reference',p_document->>'external_id','digitarq',p_document->>'unit_code',p_document->'metadata',s.id)
      returning * into d;
  else
    update public.documents set title=p_document->>'title',source_url=p_document->>'source_url',
      source_reference=p_document->>'source_reference',unit_code=p_document->>'unit_code',
      metadata=coalesce(metadata,'{}'::jsonb) || (p_document->'metadata'),archival_series_id=s.id
      where id=d.id returning * into d;
  end if;
  for pg in select * from jsonb_array_elements(p_pages) loop
    insert into public.document_import_owners(document_id,user_id)
      values(d.id,p_importer) on conflict(document_id) do nothing;
    insert into public.images(document_id,digital_order,original_filename,provider,external_page_id,
      external_filename,frame_label,source_url,thumbnail_url,storage_path,status)
      values(d.id,(pg->>'digital_order')::int,pg->>'original_filename','digitarq',pg->>'external_page_id',
        pg->>'external_filename',pg->>'frame_label',pg->>'source_url',pg->>'thumbnail_url',null,'imported') returning * into im;
    -- Reutiliza suporte fÃ­sico de eventual tentativa antiga sem imagens.
    select id into leaf from public.leaves where document_id=d.id and physical_order=im.digital_order and kind <> 'loose';
    if leaf is null then
      insert into public.leaves(document_id,physical_order,kind,sides_used)
        values(d.id,im.digital_order,'unclassified',coalesce(d.sides_default,'unknown')) returning id into leaf;
    end if;
    select id into face from public.faces where leaf_id=leaf and side='front';
    if face is null then
      insert into public.faces(leaf_id,side,content_state) values(leaf,'front','unknown') returning id into face;
    end if;
    insert into public.face_captures(face_id,image_id,position,coverage,is_primary)
      values(face,im.id,'single','full',not exists(select 1 from public.face_captures where face_id=face and is_primary));
  end loop;
  return jsonb_build_object('document',to_jsonb(d),'series',to_jsonb(s),
    'pages',(select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('capture_id',
      (select c.id from public.face_captures c where c.image_id=i.id order by c.is_primary desc,c.created_at limit 1))
      order by i.digital_order),'[]'::jsonb) from public.images i where i.document_id=d.id));
end $$;
revoke all on function public.confirm_digitarq_import(p_document jsonb, p_provenance jsonb, p_pages jsonb, p_importer uuid, p_is_admin boolean) from public,anon,authenticated;
grant execute on function public.confirm_digitarq_import(p_document jsonb, p_provenance jsonb, p_pages jsonb, p_importer uuid, p_is_admin boolean) to service_role;

create or replace function public.confirm_archival_import(
  p_document jsonb, p_provenance jsonb, p_pages jsonb, p_provider text, p_importer uuid, p_is_admin boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  a public.archives; f public.archival_funds; s public.archival_series;
  d public.documents; im public.images; pg jsonb;
  leaf uuid; face uuid; place uuid;
  found_ids text[]; wanted_ids text[];
begin
  if p_importer is null then
    raise exception using errcode='22023', message='Importer is required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('import-quota:' || p_importer::text, 0));
  if not coalesce(p_is_admin, false) and (
    select count(*) from public.document_import_owners o
    left join lateral (
      select count(l.id)::numeric as total,
        count(l.id) filter (where l.is_verified)::numeric as verified
      from public.images i
      join public.face_captures c on c.image_id=i.id
      join public.regions z on z.capture_id=c.id
      join public.lines l on l.region_id=z.id
      where i.document_id=o.document_id
    ) p on true
    where o.user_id=p_importer and
      (p.total=0 or p.verified/p.total < 0.60)
  ) >= 1 then
    raise exception using errcode='P0001', message='IMPORT_QUOTA_REACHED';
  end if;
  if jsonb_typeof(p_pages) is distinct from 'array' or jsonb_array_length(p_pages) = 0
     or p_provider not in ('digitarq','archeevo')
     or p_document->>'provider' is distinct from p_provider
     or (p_provider = 'digitarq' and coalesce(p_document->>'external_id','') !~ '^[0-9a-f]{32}$')
     or (p_provider = 'archeevo' and coalesce(p_document->>'external_id','') !~ '^[1-9][0-9]{0,11}$') then
    raise exception using errcode='22023', message='Invalid import';
  end if;
  place := (p_document->'metadata'->>'place_id')::uuid;
  perform 1 from public.places where id=place and kind in ('freguesia','freguesia_atual') for share;
  if not found then raise exception using errcode='22023', message='Invalid parish'; end if;
  if exists (select 1 from jsonb_array_elements(p_pages) x
             where coalesce(x->>'external_page_id','') !~ '^[0-9]+$'
                or (p_provider = 'digitarq' and x->>'source_url' is distinct from
                   'https://digitarq.arquivos.pt/rdigital/dissemination?fileId=' || (x->>'external_page_id'))
                or (p_provider = 'archeevo' and x->>'source_url' !~
                   '^https://pesquisa\.auc\.uc\.pt/api/storage/storageobject\?objectId=vault%3A%2F%2FDISSEMINATION%2F[0-9A-F]{32}$')
                or (p_provider = 'archeevo' and coalesce(x->>'thumbnail_url','') <> '' and x->>'thumbnail_url' !~
                   '^https://pesquisa\.auc\.uc\.pt/api/storage/storageobject\?objectId=vault%3A%2F%2FTHUMB%2F[0-9A-F]{32}$')) then
    raise exception using errcode='22023', message='Invalid image source';
  end if;
  select array_agg(x->>'external_page_id' order by x->>'external_page_id')
    into wanted_ids from jsonb_array_elements(p_pages) x;
  if (select count(distinct x->>'external_page_id') from jsonb_array_elements(p_pages) x) <> jsonb_array_length(p_pages)
     or (select count(distinct (x->>'digital_order')::int) from jsonb_array_elements(p_pages) x) <> jsonb_array_length(p_pages) then
    raise exception using errcode='22023', message='Duplicate images';
  end if;
  -- Serializa a mesma identidade entre processos/servidores; Ã­ndice cobre outras escritas.
  perform pg_advisory_xact_lock(hashtextextended(p_provider || ':' || (p_document->>'external_id'),0));
  select * into d from public.documents where provider=p_provider
    and external_id=p_document->>'external_id' for update;
  if d.id is not null then
    if d.collection_id is distinct from (p_document->>'collection_id')::uuid then
      raise exception 'IMPORT_CONFLICT';
    end if;
    select array_agg(external_page_id order by external_page_id) into found_ids
      from public.images where document_id=d.id;
    if found_ids is not null and found_ids is distinct from wanted_ids then
      raise exception 'IMPORT_CONFLICT';
    end if;
    -- RepetiÃ§Ã£o da mesma confirmaÃ§Ã£o retorna IDs existentes, sem sobrescrever curadoria.
    if found_ids is not null then
      return jsonb_build_object('document',to_jsonb(d),'series',
        (select to_jsonb(v) from public.archival_series v where id=d.archival_series_id),
        'pages',(select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('capture_id',
          (select c.id from public.face_captures c where c.image_id=i.id order by c.is_primary desc,c.created_at limit 1))
          order by i.digital_order),'[]'::jsonb) from public.images i where i.document_id=d.id));
    end if;
  end if;
  insert into public.archives(code,country_code,name,portal_url,oai_base_url,oai_set_spec)
    values(p_provenance->'archive'->>'code',p_provenance->'archive'->>'country_code',
      p_provenance->'archive'->>'name',
      case when p_provider='archeevo' then 'https://pesquisa.auc.uc.pt' else 'https://digitarq.arquivos.pt' end,
      case when p_provider='digitarq' then 'https://digitarq.arquivos.pt/oai' else null end,
      case when p_provider='digitarq' then p_provenance->'archive'->>'code' else null end)
    on conflict(code) do update set name=excluded.name returning * into a;
  insert into public.archival_funds(archive_id,group_code,code,title,external_id,source_url,place_id)
    values(a.id,p_provenance->'fund'->>'group_code',p_provenance->'fund'->>'code',
      p_provenance->'fund'->>'title',p_provenance->'fund'->>'external_id',
      p_provenance->'fund'->>'source_url',place)
    on conflict(archive_id,group_code,code) do update set title=excluded.title,
      external_id=excluded.external_id,source_url=excluded.source_url,place_id=excluded.place_id returning * into f;
  insert into public.archival_series(fund_id,code,title,external_id,source_url,record_type)
    values(f.id,p_provenance->'series'->>'code',p_provenance->'series'->>'title',
      p_provenance->'series'->>'external_id',p_provenance->'series'->>'source_url',p_provenance->'series'->>'record_type')
    on conflict(fund_id,code) do update set title=excluded.title,external_id=excluded.external_id,
      source_url=excluded.source_url,record_type=excluded.record_type returning * into s;
  if d.id is null then
    insert into public.documents(collection_id,title,source_url,source_reference,external_id,provider,unit_code,metadata,archival_series_id)
      values((p_document->>'collection_id')::uuid,p_document->>'title',p_document->>'source_url',
        p_document->>'source_reference',p_document->>'external_id',p_provider,p_document->>'unit_code',p_document->'metadata',s.id)
      returning * into d;
  else
    update public.documents set title=p_document->>'title',source_url=p_document->>'source_url',
      source_reference=p_document->>'source_reference',unit_code=p_document->>'unit_code',
      metadata=coalesce(metadata,'{}'::jsonb) || (p_document->'metadata'),archival_series_id=s.id
      where id=d.id returning * into d;
  end if;
  for pg in select * from jsonb_array_elements(p_pages) loop
    insert into public.document_import_owners(document_id,user_id)
      values(d.id,p_importer) on conflict(document_id) do nothing;
    insert into public.images(document_id,digital_order,original_filename,provider,external_page_id,
      external_filename,frame_label,source_url,thumbnail_url,storage_path,status)
      values(d.id,(pg->>'digital_order')::int,pg->>'original_filename',p_provider,pg->>'external_page_id',
        pg->>'external_filename',pg->>'frame_label',pg->>'source_url',pg->>'thumbnail_url',null,'imported') returning * into im;
    -- Reutiliza suporte fÃ­sico de eventual tentativa antiga sem imagens.
    select id into leaf from public.leaves where document_id=d.id and physical_order=im.digital_order and kind <> 'loose';
    if leaf is null then
      insert into public.leaves(document_id,physical_order,kind,sides_used)
        values(d.id,im.digital_order,'unclassified',coalesce(d.sides_default,'unknown')) returning id into leaf;
    end if;
    select id into face from public.faces where leaf_id=leaf and side='front';
    if face is null then
      insert into public.faces(leaf_id,side,content_state) values(leaf,'front','unknown') returning id into face;
    end if;
    insert into public.face_captures(face_id,image_id,position,coverage,is_primary)
      values(face,im.id,'single','full',not exists(select 1 from public.face_captures where face_id=face and is_primary));
  end loop;
  return jsonb_build_object('document',to_jsonb(d),'series',to_jsonb(s),
    'pages',(select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('capture_id',
      (select c.id from public.face_captures c where c.image_id=i.id order by c.is_primary desc,c.created_at limit 1))
      order by i.digital_order),'[]'::jsonb) from public.images i where i.document_id=d.id));
end $$;
revoke all on function public.confirm_archival_import(p_document jsonb, p_provenance jsonb, p_pages jsonb, p_provider text, p_importer uuid, p_is_admin boolean) from public,anon,authenticated;
grant execute on function public.confirm_archival_import(p_document jsonb, p_provenance jsonb, p_pages jsonb, p_provider text, p_importer uuid, p_is_admin boolean) to service_role;

commit;
