begin;

create table public.historical_evidence (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('family','social','residence','life_place','documentary',
    'historical_locality','historical_name','parish_correspondence','historical_perimeter')),
  relation_type text,
  person_id uuid references public.persons(id),
  related_person_id uuid references public.persons(id),
  place_id uuid references public.places(id),
  related_place_id uuid references public.places(id),
  record_id uuid references public.records(id),
  page_id uuid references public.images(id),
  relationship_id uuid references public.person_relationships(id),
  excerpt text not null check (length(btrim(excerpt)) between 3 and 4000),
  source_reference text check (length(source_reference) between 3 and 500),
  historical_name text,
  geometry jsonb,
  start_year smallint check (start_year between 1 and 9999),
  end_year smallint check (end_year between 1 and 9999),
  uncertainty text,
  certainty text not null check (certainty in ('explicit','inferred')),
  identity_key text not null,
  validation_status text not null default 'pending' check (validation_status in ('pending','approved','rejected')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  check (end_year is null or start_year is null or end_year >= start_year),
  check (person_id is null or kind in ('family','social','residence','life_place','documentary')),
  check (person_id is not null or (place_id is not null and kind in ('historical_locality','historical_name','parish_correspondence','historical_perimeter'))),
  check (kind not in ('family','social','documentary') or (related_person_id is not null and person_id <> related_person_id)),
  check (kind not in ('residence','life_place') or (place_id is not null and start_year is not null)),
  check (kind <> 'residence' or end_year is not null),
  check (kind <> 'historical_name' or nullif(btrim(historical_name), '') is not null),
  check (kind <> 'parish_correspondence' or (related_place_id is not null and related_place_id <> place_id)),
  check (kind <> 'historical_perimeter' or (geometry is not null and start_year is not null and end_year is not null and source_reference is not null)),
  check ((record_id is not null and page_id is not null) or (person_id is null and record_id is null and page_id is null and source_reference is not null)),
  check ((validation_status = 'approved') = (approved_at is not null))
);

create unique index historical_evidence_active_identity on public.historical_evidence(identity_key)
  where validation_status in ('pending','approved');
create index historical_evidence_person_idx on public.historical_evidence(person_id, created_at desc);
create index historical_evidence_related_person_idx on public.historical_evidence(related_person_id, created_at desc);
create index historical_evidence_place_idx on public.historical_evidence(place_id, created_at desc);
create index historical_evidence_author_idx on public.historical_evidence(created_by, validation_status);

create table public.historical_evidence_decisions (
  evidence_id uuid primary key references public.historical_evidence(id),
  reviewer_id uuid not null references auth.users(id),
  decision text not null check (decision in ('approved','rejected')),
  justification text not null check (length(btrim(justification)) between 3 and 4000),
  decided_at timestamptz not null default now()
);

create table public.parish_patronage_criteria (
  parish_id uuid primary key references public.places(id),
  criteria jsonb not null,
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);

create table public.parish_patronages (
  researcher_id uuid not null references auth.users(id),
  parish_id uuid not null references public.places(id),
  earned_at timestamptz not null default now(),
  approved_by uuid not null references auth.users(id),
  criteria jsonb not null,
  contributions jsonb not null,
  primary key (researcher_id, parish_id),
  check (researcher_id <> approved_by)
);
create index parish_patronages_by_parish on public.parish_patronages(parish_id, earned_at);

alter table public.historical_evidence enable row level security;
alter table public.historical_evidence_decisions enable row level security;
alter table public.parish_patronage_criteria enable row level security;
alter table public.parish_patronages enable row level security;
revoke all on public.historical_evidence, public.historical_evidence_decisions,
  public.parish_patronage_criteria, public.parish_patronages from public, anon, authenticated;
grant select, insert, update on public.historical_evidence, public.parish_patronage_criteria to service_role;
grant select, insert on public.historical_evidence_decisions, public.parish_patronages to service_role;

create function public.decide_historical_evidence(p_evidence uuid, p_reviewer uuid, p_decision text, p_justification text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  item public.historical_evidence%rowtype;
  link_id uuid;
  a uuid;
  b uuid;
  link_category text;
  family_type text;
  reciprocal boolean;
begin
  select * into item from public.historical_evidence where id = p_evidence for update;
  if not found then
    raise sqlstate 'PT404' using message = 'Evidência não encontrada.';
  end if;
  if item.created_by = p_reviewer then
    raise sqlstate 'PT403' using message = 'A decisão exige revisão por outra conta.';
  end if;
  if item.validation_status <> 'pending' then
    raise sqlstate 'PT409' using message = 'Esta evidência já foi revisada.';
  end if;
  if p_decision = 'approved' and item.record_id is not null and not exists (
    select from public.regions r join public.face_captures f on f.id = r.capture_id
    where r.record_id = item.record_id and f.image_id = item.page_id
  ) then
    raise sqlstate 'PT422' using message = 'A página já não pertence ao registro citado.';
  end if;
  if p_decision = 'approved' and item.person_id is not null and exists (
    select from unnest(array[item.person_id,item.related_person_id]) p(id) where p.id is not null
    and not exists (select from public.record_persons where record_id = item.record_id and person_id = p.id)
  ) then
    raise sqlstate 'PT422' using message = 'O registro citado já não identifica todas as pessoas do vínculo.';
  end if;
  if p_decision = 'approved' and item.kind = 'residence' and item.certainty = 'explicit' then
    perform pg_advisory_xact_lock(hashtextextended('historical-residence:' || item.person_id::text,0));
    if exists (select from public.historical_evidence e where e.person_id = item.person_id
      and e.kind = 'residence' and e.validation_status = 'approved' and e.certainty = 'explicit'
      and e.place_id <> item.place_id and e.start_year <= item.end_year and e.end_year >= item.start_year) then
      raise sqlstate 'PT422' using message = 'Já há uma residência confirmada em outro lugar nesse período. Confira o intervalo documentado.';
    end if;
  end if;
  if (p_decision = 'approved' and item.certainty = 'explicit'
      and item.kind in ('family','social')) then
    link_category := case
      when item.relation_type = 'parent' then 'parent_child'
      when item.relation_type in ('marriage','former_spouse') then 'couple'
      else 'social' end;
    family_type := case when item.relation_type = 'parent' then 'unknown' else item.relation_type end;
    reciprocal := item.relation_type in ('marriage','former_spouse','sibling_of','cousin_of','compadre','neighbor','co_occurrence');
    a := case when reciprocal then least(item.person_id, item.related_person_id) else item.person_id end;
    b := case when reciprocal then greatest(item.person_id, item.related_person_id) else item.related_person_id end;
    select r.id into link_id from public.person_relationships r
      where r.person_id = a and r.related_person_id = b and r.category = link_category
        and (r.type = family_type or link_category = 'parent_child' and r.type in ('biological','adopted'))
        and r.status in ('confirmed','documented')
      order by r.created_at limit 1;
    if link_id is null then
      link_id := public.save_genealogy_relationship(
        jsonb_build_object('person_id',a,'related_person_id',b,'category',link_category,'type',family_type,
          'direction',case when reciprocal then 'reciprocal' else 'directed' end,'status','documented'),
        jsonb_build_object('record_id',item.record_id,'original_text',item.excerpt),p_reviewer);
    else
      insert into public.relationship_assertions (relationship_id, record_id, original_text, verification_status, verified_by)
        values (link_id, item.record_id, item.excerpt, 'documented', p_reviewer) on conflict do nothing;
    end if;
  end if;
  if p_decision = 'approved' and item.certainty = 'explicit' and item.kind = 'historical_name'
    and item.record_id is null then
    insert into public.place_name_variants(place_id, name, name_type, source_reference)
      values (item.place_id, item.historical_name, 'historical_name', item.source_reference) on conflict do nothing;
  end if;
  insert into public.historical_evidence_decisions(evidence_id, reviewer_id, decision, justification)
    values (p_evidence, p_reviewer, p_decision, p_justification);
  update public.historical_evidence set validation_status = p_decision, relationship_id = link_id,
    approved_at = case when p_decision = 'approved' then now() end where id = p_evidence;
end;
$$;

-- O denominador só inclui livros, páginas e registros realmente catalogados no acervo público da freguesia selecionada.
create function public.evaluate_parish_patronage(p_parish uuid, p_researcher uuid, p_reviewer uuid, p_award boolean)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  rule jsonb;
  facts jsonb;
  qualifies boolean;
begin
  select criteria into rule from public.parish_patronage_criteria where parish_id = p_parish for share;
  if not found then
    raise sqlstate 'PT422' using message = 'Configure os critérios desta freguesia primeiro.';
  end if;
  with books as materialized (
    select d.id, d.title, d.metadata from public.documents d
    join public.collections c on c.id = d.collection_id where c.place_id = p_parish and not c.is_private
  ), parish_pages as materialized (
    select i.id, i.document_id, i.workflow_status from public.images i join books b on b.id = i.document_id
  ), parish_records as materialized (
    select r.id, r.document_id, r.completeness = 'complete' and coalesce(c.is_verified, false) as is_verified
    from public.records r join books b on b.id = r.document_id left join public.record_content c on c.record_id = r.id
  ), contribution_lines as materialized (
    select distinct train.id, train.page_id, train.document_id, train.record_id,
      coalesce(t.created_by = p_researcher,false) as authored, judgment.reviewed
    from books b join public.v_training_lines train on train.document_id = b.id
    join public.line_transcriptions t on t.id = train.transcription_id
    cross join lateral (
      select coalesce(bool_or(user_id = p_researcher and decision = 'confirmed' and transcription_id = t.id), false) as reviewed,
        coalesce(sum(weight) filter (where user_id <> p_researcher and decision = 'confirmed' and transcription_id = t.id), 0) as independent_weight
      from (select distinct on (user_id) user_id, decision, transcription_id, coalesce(nullif(weight, 0), 2) as weight
            from public.line_validation_events where line_id = train.id and user_id is not null
            order by user_id, created_at desc, id desc) decisions
    ) judgment
    where ((t.created_by = p_researcher and (not (rule->>'independent')::boolean or judgment.independent_weight >= 10))
        or (t.created_by is distinct from p_researcher and judgment.reviewed))
  ), worked_pages as (select distinct page_id, document_id from contribution_lines),
  worked_records as (select distinct r.id from parish_records r join contribution_lines l on l.record_id = r.id where r.is_verified),
  worked_books as (
    select b.id, b.title, b.metadata->>'start_year' as start_year, b.metadata->>'end_year' as end_year,
      count(w.page_id) as pages_worked, count(p.id) as pages_total,
      bool_and(w.page_id is not null and p.workflow_status = 'completed') as completed
    from books b join parish_pages p on p.document_id = b.id
    left join worked_pages w on w.page_id = p.id group by b.id,b.title,b.metadata having count(w.page_id) > 0
  ), accuracy as (
    select count(distinct review.line_id) as sample, count(distinct review.line_id) filter (
      where trim(review.submitted_text) = trim(review.reviewed_text)) as exact
    from public.admin_line_reviews review join public.workspace_changes audit on audit.id = review.change_id
    join parish_pages p on p.id = audit.page_id
    where review.contributor_id = p_researcher
      and not exists (select 1 from public.admin_line_reviews later where later.line_id = review.line_id
        and later.contributor_id = review.contributor_id and (later.reviewed_at, later.transcription_id) > (review.reviewed_at, review.transcription_id))
  )
  select jsonb_build_object(
    'records_validated', (select count(*) from worked_records), 'records_cataloged', (select count(*) from parish_records),
    'record_coverage', coalesce(round(100.0 * (select count(*) from worked_records) / nullif((select count(*) from parish_records),0),2),0),
    'pages_worked', (select count(*) from worked_pages), 'pages_cataloged', (select count(*) from parish_pages),
    'page_coverage', coalesce(round(100.0 * (select count(*) from worked_pages) / nullif((select count(*) from parish_pages),0),2),0),
    'books_worked', (select count(*) from worked_books), 'books_completed', (select count(*) from worked_books where completed),
    'books_cataloged', (select count(*) from books), 'reviews', (select count(*) from contribution_lines where reviewed and not authored),
    'books', (select coalesce(jsonb_agg(to_jsonb(worked_books) order by start_year, id), '[]'::jsonb) from worked_books),
    'record_ids', (select coalesce(jsonb_agg(id order by id), '[]'::jsonb) from worked_records),
    'periods', (select coalesce(jsonb_agg(distinct left(start_year,3)) filter (where start_year ~ '^[0-9]{4}$'), '[]'::jsonb) from worked_books),
    'accuracy_sample', sample, 'accuracy', round(100.0 * exact / nullif(sample,0),2)) into facts from accuracy;

  qualifies := (facts->>'record_coverage')::numeric >= (rule->>'record_coverage')::numeric
    and (facts->>'page_coverage')::numeric >= (rule->>'page_coverage')::numeric
    and (facts->>'records_validated')::int >= (rule->>'records')::int
    and (facts->>'books_completed')::int >= (rule->>'books')::int
    and (facts->>'reviews')::int >= (rule->>'reviews')::int
    and jsonb_array_length(facts->'periods') >= (rule->>'periods')::int
    and ((rule->>'accuracy')::numeric = 0 or (
      (facts->>'accuracy_sample')::int >= (rule->>'accuracy_sample')::int
      and coalesce((facts->>'accuracy')::numeric >= (rule->>'accuracy')::numeric,false)));
  if p_award then
    if p_reviewer = p_researcher or not qualifies then
      raise sqlstate 'PT422' using message = 'O reconhecimento exige avaliação independente e o cumprimento dos critérios.';
    end if;
    insert into public.parish_patronages(researcher_id, parish_id, approved_by, criteria, contributions)
      values (p_researcher, p_parish, p_reviewer, rule, facts) on conflict do nothing;
  end if;
  return jsonb_build_object('criteria',rule,'contributions',facts,'qualifies',qualifies);
end;
$$;

revoke all on function public.decide_historical_evidence(uuid,uuid,text,text),
  public.evaluate_parish_patronage(uuid,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.decide_historical_evidence(uuid,uuid,text,text),
  public.evaluate_parish_patronage(uuid,uuid,uuid,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
