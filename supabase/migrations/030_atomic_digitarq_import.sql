-- Aplicar manualmente no SQL Editor. Não remove nem mescla dados existentes.
begin;
-- Se houver duplicados históricos, interrompe para revisão, sem apagar acervo.
create unique index if not exists documents_digitarq_identity_uq
  on public.documents (external_id) where provider = 'digitarq' and external_id is not null;

create or replace function public.confirm_digitarq_import(
  p_document jsonb, p_provenance jsonb, p_pages jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  a public.archives; f public.archival_funds; s public.archival_series;
  d public.documents; im public.images; pg jsonb;
  leaf uuid; face uuid; place uuid;
  found_ids text[]; wanted_ids text[];
begin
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
  -- Serializa a mesma identidade entre processos/servidores; índice cobre outras escritas.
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
    -- Repetição da mesma confirmação retorna IDs existentes, sem sobrescrever curadoria.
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
    insert into public.images(document_id,digital_order,original_filename,provider,external_page_id,
      external_filename,frame_label,source_url,thumbnail_url,storage_path,status)
      values(d.id,(pg->>'digital_order')::int,pg->>'original_filename','digitarq',pg->>'external_page_id',
        pg->>'external_filename',pg->>'frame_label',pg->>'source_url',pg->>'thumbnail_url',null,'imported') returning * into im;
    -- Reutiliza suporte físico de eventual tentativa antiga sem imagens.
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
-- Apenas backend privilegiado; sem SECURITY DEFINER nem RPC pública de escrita.
revoke all on function public.confirm_digitarq_import(jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.confirm_digitarq_import(jsonb,jsonb,jsonb) to service_role;
commit;
