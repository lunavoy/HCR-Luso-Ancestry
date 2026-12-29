-- Reputação baseada nas decisões do acervo. Aplicar depois da migração 076.
begin;

alter table public.workspace_profiles
  add column researcher_visibility text not null default 'public' check (researcher_visibility in ('public', 'private')),
  add column researcher_show_bio boolean not null default true,
  add column researcher_show_contributions boolean not null default true,
  add column researcher_show_progress boolean not null default false,
  add column researcher_interests text[] not null default '{}' check (cardinality(researcher_interests) <= 12),
  add column researcher_primary_specialty text,
  add column researcher_featured_achievements text[] not null default '{}' check (cardinality(researcher_featured_achievements) <= 4);

create table public.researcher_follows (
  follower_id uuid not null references auth.users(id) on delete cascade,
  researcher_id uuid not null references auth.users(id) on delete cascade,
  followed_at timestamptz not null default now(),
  primary key (follower_id, researcher_id),
  check (follower_id <> researcher_id)
);
create index researcher_follows_by_researcher_idx on public.researcher_follows (researcher_id);

create table public.researcher_milestone_rules (
  key text primary key,
  family text not null,
  metric text not null,
  title text not null,
  description text not null,
  unit text not null,
  target integer not null check (target > 0),
  prerequisite_key text references public.researcher_milestone_rules(key),
  minimum_samples integer check (minimum_samples > 0),
  minimum_days integer check (minimum_days > 0),
  check (metric <> 'accuracy' or (target <= 10000 and minimum_samples is not null and minimum_days is not null))
);

alter table public.researcher_follows enable row level security;
alter table public.researcher_milestone_rules enable row level security;
revoke all on public.researcher_follows, public.researcher_milestone_rules from public, anon, authenticated;
grant select, insert, delete on public.researcher_follows to service_role;
grant select, insert, update, delete on public.researcher_milestone_rules to service_role;

insert into public.researcher_milestone_rules (key, family, metric, title, description, unit, target)
select a.metric || '-' || a.target, a.family, a.metric, a.title,
       a.target::text || ' ' || a.unit || '.', a.unit, a.target
from (values
  ('transcricao', 'confirmedLines', 'Primeiro Traço', 'linha confirmada', 1),
  ('transcricao', 'confirmedLines', 'Aprendiz da Escrita', 'linhas confirmadas', 10),
  ('transcricao', 'confirmedLines', 'Escrivão', 'linhas confirmadas', 50),
  ('transcricao', 'confirmedLines', 'Transcritor', 'linhas confirmadas', 100),
  ('transcricao', 'confirmedLines', 'Mestre da Transcrição', 'linhas confirmadas', 500),
  ('transcricao', 'confirmedLines', 'Guardião dos Registros', 'linhas confirmadas', 1000),
  ('transcricao', 'confirmedLines', 'Cronista Histórico', 'linhas confirmadas', 5000),
  ('transcricao', 'confirmedLines', 'Mestre dos Arquivos', 'linhas confirmadas', 10000),
  ('revisao', 'acceptedCorrections', 'Olho Atento', 'correção aceita', 1),
  ('revisao', 'approvedReviews', 'Revisor', 'revisões aprovadas', 10),
  ('revisao', 'approvedReviews', 'Leitor Experiente', 'revisões aprovadas', 50),
  ('revisao', 'approvedReviews', 'Perito Documental', 'revisões aprovadas', 100),
  ('revisao', 'approvedReviews', 'Guardião da Transcrição', 'revisões aprovadas', 500),
  ('genealogia', 'familyRelations', 'Primeira Relação', 'relação familiar validada', 1),
  ('genealogia', 'familyRelations', 'Conector de Gerações', 'relações familiares validadas', 10),
  ('genealogia', 'familyRelations', 'Detetive de Linhagens', 'relações familiares validadas', 50),
  ('genealogia', 'reconstructedFamilies', 'Reconstrutor de Famílias', 'filiação reconstruída', 1),
  ('genealogia', 'reconstructedFamilies', 'Tecelão de Linhagens', 'filiações reconstruídas', 10),
  ('relacoes', 'socialRelations', 'Investigador Social', 'relações sociais validadas', 10),
  ('relacoes', 'placeRelations', 'Primeiro Vínculo Territorial', 'relação verificada entre pessoa e lugar', 1),
  ('relacoes', 'documentaryRelations', 'Memorialista', 'relações documentais validadas', 10),
  ('paleografia', 'paleography', 'Primeiro Decifrador', 'leitura paleográfica validada', 1),
  ('paleografia', 'paleography', 'Aprendiz da Paleografia', 'leituras paleográficas validadas', 10),
  ('paleografia', 'paleography', 'Leitor de Manuscritos', 'leituras paleográficas validadas', 50),
  ('paleografia', 'paleography', 'Especialista em Caligrafia', 'leituras paleográficas validadas', 100),
  ('paleografia', 'paleography', 'Mestre da Paleografia', 'leituras paleográficas validadas', 500),
  ('paleografia', 'paleography', 'Guardião da Escrita Histórica', 'leituras paleográficas validadas', 1000),
  ('comunidade', 'helpfulAnswers', 'Primeira Ajuda', 'resposta aceita', 1),
  ('comunidade', 'helpfulAnswers', 'Colaborador', 'respostas aceitas', 10),
  ('comunidade', 'helpfulAnswers', 'Mentor', 'respostas aceitas', 25),
  ('comunidade', 'helpfulAnswers', 'Conselheiro', 'respostas aceitas', 50),
  ('comunidade', 'helpfulAnswers', 'Referência Comunitária', 'respostas aceitas', 100),
  ('exploracao', 'firstBooks', 'Pioneiro', 'livro com primeira linha confirmada', 1),
  ('exploracao', 'firstCollections', 'Primeiro Pesquisador de uma Coleção', 'coleção com primeira linha confirmada', 1),
  ('exploracao', 'firstParishes', 'Explorador de Localidades', 'freguesia com primeira linha confirmada', 3),
  ('exploracao', 'firstBooks', 'Desbravador de Arquivos', 'livros com primeira linha confirmada', 10)
) as a(family, metric, title, unit, target);

insert into public.researcher_milestone_rules (key, family, metric, title, description, unit, target)
select a.metric || '-' || n, a.family, a.metric, a.title,
       n::text || ' ' || a.unit || '.', a.unit, n
from (values
  ('batismos', 'baptisms', 'Cegonha', 'batismos validados'),
  ('casamentos', 'marriages', 'Cupido', 'casamentos validados'),
  ('obitos', 'deaths', 'Anjo', 'óbitos validados')
) as a(family, metric, title, unit) cross join unnest(array[10, 50, 100, 500, 1000]) as n;

insert into public.researcher_milestone_rules (key, family, metric, title, description, unit, target)
values
  ('geografia-1', 'geografia', 'historicalPlaces', 'Aprendiz de Geografia Histórica', 'Identifique uma localidade histórica com evidência validada.', 'localidades históricas', 1),
  ('geografia-2', 'geografia', 'historicalNames', 'Estudioso de Geografia Histórica', 'Valide cinco topônimos históricos.', 'topônimos validados', 5),
  ('geografia-3', 'geografia', 'parishCorrespondences', 'Especialista em Geografia Histórica', 'Valide dez correspondências entre freguesias.', 'correspondências validadas', 10),
  ('geografia-4', 'geografia', 'historicalPerimeters', 'Mestre de Geografia Histórica', 'Reconstrua cinco perímetros com fontes validadas.', 'perímetros validados', 5),
  ('geografia-5', 'geografia', 'historicalPerimeters', 'Guardião de Geografia Histórica', 'Reconstrua vinte perímetros com fontes validadas.', 'perímetros validados', 20);

update public.researcher_milestone_rules set prerequisite_key = 'geografia-' || (right(key, 1)::integer - 1)::text
where key in ('geografia-2', 'geografia-3', 'geografia-4', 'geografia-5');

insert into public.researcher_milestone_rules (key, family, metric, title, description, unit, target, minimum_samples, minimum_days)
select 'accuracy-' || target, 'precisao', 'accuracy', 'Precisão sustentada · ' || label,
       'Precisão avaliada por categoria documental, com gabarito da administração.', '%', target, 100, 30
from (values (9500, '95%'), (9800, '98%'), (9900, '99%'), (9990, '99,9%')) as a(target, label);

-- Restringe o acesso tanto na consulta individual quanto na listagem de perfis.
create function public.researcher_document_visible(p_document_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.documents d left join public.collections c on c.id = d.collection_id
    where d.id = p_document_id and not coalesce(c.is_private, false)
  );
$$;

create index if not exists line_transcriptions_human_author_idx
  on public.line_transcriptions (created_by, line_id) where source = 'human';
create index if not exists line_validation_events_researcher_idx
  on public.line_validation_events (user_id, line_id, created_at desc, id desc) where user_id is not null;
create index if not exists glyphs_validated_researcher_idx
  on public.glyphs (created_by) where status = 'validated' and deleted_at is null;
create index if not exists workspace_changes_reputation_events_idx
  on public.workspace_changes (user_id, id) where changes @> '[{"kind":"reading"}]';

-- Um crédito por pesquisador, operação e alvo. O mesmo alvo pode comprovar atos
-- distintos, como transcrever, revisar e concluir uma validação.
create function public.researcher_contribution_evidence(p_user_id uuid, p_public_only boolean)
returns table (metric text, target_key text, credited_at timestamptz, category text)
language sql stable security invoker set search_path = '' as $$
  with own_votes as materialized (
    select distinct on (e.line_id) e.line_id, e.transcription_id, e.decision, e.user_level
    from public.line_validation_events e where e.user_id = p_user_id
    order by e.line_id, e.created_at desc, e.id desc
  ), own_reading as materialized (
    select w.created_at, w.id, item.event, item.seq
    from public.workspace_changes w
    cross join lateral jsonb_array_elements(w.changes) with ordinality as item(event, seq)
    where w.user_id = p_user_id and w.changes @> '[{"kind":"reading"}]'
      and item.event->>'kind' = 'reading'
  ), candidates as (
    select t.line_id from public.line_transcriptions t
      where t.created_by = p_user_id and t.source = 'human' and t.is_current
    union select v.line_id from own_votes v
    union select (w.event->>'line_id')::uuid from own_reading w
      where w.event->>'line_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  ), valid as materialized (
    select l.id, l.verified_by, coalesce(l.verified_at, t.created_at) as at,
           t.id as version_id, t.created_by, t.text, t.ai_text, t.justification,
           a.record_id, i.document_id, r.record_type, f.image_id as page_id
    from candidates c
    join public.lines l on l.id = c.line_id and l.is_verified
    join public.line_transcriptions t on t.line_id = l.id and t.is_current and t.is_verified
      and t.source = 'human' and nullif(btrim(t.text), '') is not null
    join public.regions a on a.id = l.region_id
    join public.face_captures f on f.id = a.capture_id
    join public.images i on i.id = f.image_id
    left join public.records r on r.id = a.record_id
    where not p_public_only or public.researcher_document_visible(i.document_id)
  ), word_votes as (
    select distinct on (e.event->>'line_id', e.event->>'target') e.event, e.created_at
    from own_reading e where e.event->>'event' = 'word'
    order by e.event->>'line_id', e.event->>'target', e.id desc, e.seq desc
  ), accepted_words as (
    select distinct v.id
    from word_votes w join valid v on v.id::text = w.event->>'line_id'
    where w.event->>'decision' = 'confirmed' and w.created_at <= v.at
      and w.event->>'text' = (regexp_split_to_array(btrim(v.text), '[[:space:]]+'))[
        case when w.event->>'token_index' ~ '^[0-9]{1,6}$' then (w.event->>'token_index')::integer + 1 end]
  ), credits as materialized (
    select v.*, coalesce(rev.transcription_id is not null, false) as corrected,
           v.created_by = p_user_id as authored,
           w.id is not null as read_word,
           e.transcription_id is not null as read_line,
           e.user_level in ('cacho', 'vinho', 'admin') and v.created_by is distinct from p_user_id as reviewed
    from valid v
    left join own_votes e on e.line_id = v.id and e.transcription_id = v.version_id and e.decision = 'confirmed'
    left join accepted_words w on w.id = v.id
    left join lateral (
      select rv.transcription_id from public.admin_line_reviews rv
      where rv.contributor_id = p_user_id and rv.line_id = v.id and rv.submitted_text = rv.reviewed_text
        and rv.transcription_id = v.version_id limit 1
    ) rev on true
  ), record_credits as materialized (
    select c.record_id, min(greatest(c.at, coalesce(r.verified_at, rc.updated_at))) as at, r.record_type
    from credits c join public.records r on r.id = c.record_id
    join public.record_content rc on rc.record_id = r.id and rc.is_verified
    where r.completeness = 'complete' and (c.authored or c.read_line or c.read_word)
    group by c.record_id, r.record_type
  ), own_books as materialized (
    select distinct c.document_id, d.collection_id, col.place_id
    from credits c join public.documents d on d.id = c.document_id
    left join public.collections col on col.id = d.collection_id
    where c.authored
  ), first_book_line as materialized (
    select b.*, first_line.at, first_line.author
    from own_books b cross join lateral (
      select coalesce(l.verified_at, t.created_at) as at, t.created_by as author
      from public.images i join public.face_captures f on f.image_id = i.id
      join public.regions a on a.capture_id = f.id
      join public.lines l on l.region_id = a.id and l.is_verified
      join public.line_transcriptions t on t.line_id = l.id and t.is_current and t.is_verified
      where i.document_id = b.document_id and t.source = 'human' and t.created_by is not null
        and nullif(btrim(t.text), '') is not null
      order by coalesce(l.verified_at, t.created_at), l.id limit 1
    ) first_line
  ), glyphs as (
    select g.page_id::text || ':' || coalesce(g.line_id::text, '') || ':' || a.points::text as key,
           min(g.validated_at) as at
    from public.glyphs g join public.paleographic_labels p on p.glyph_id = g.id
    join public.glyph_annotations a on a.glyph_id = g.id join public.images i on i.id = g.page_id
    where g.created_by = p_user_id and g.status = 'validated' and g.deleted_at is null
      and g.validated_by is distinct from g.created_by and g.validated_at is not null
      and p.reading = 'identified' and p.category <> 'unknown'
      and (not p_public_only or public.researcher_document_visible(i.document_id))
    group by 1
  )
  select 'confirmedLines', c.id::text, c.at, c.record_type from credits c where c.authored or c.read_line or c.read_word
  union all select 'acceptedCorrections', c.id::text, c.at, c.record_type from credits c
    where c.corrected or (c.authored and c.verified_by is distinct from p_user_id and c.verified_by is not null
      and (nullif(btrim(c.justification), '') is not null or (c.ai_text is not null and c.ai_text <> c.text) or c.read_word))
  union all select 'approvedReviews', c.id::text, c.at, c.record_type from credits c
    where c.reviewed or (c.authored and nullif(btrim(c.justification), '') is not null
                        and c.verified_by is distinct from p_user_id and c.verified_by is not null)
  union all select 'lineValidations', c.id::text, c.at, c.record_type from credits c where c.verified_by = p_user_id
  union all select 'validatedRecords', r.record_id::text, r.at, r.record_type from record_credits r
  union all select 'baptisms', r.record_id::text, r.at, r.record_type from record_credits r where r.record_type = 'baptism'
  union all select 'marriages', r.record_id::text, r.at, r.record_type from record_credits r where r.record_type = 'marriage'
  union all select 'deaths', r.record_id::text, r.at, r.record_type from record_credits r where r.record_type = 'death'
  union all select 'paleography', g.key, g.at, null from glyphs g
  union all select 'firstBooks', b.document_id::text, b.at, null from first_book_line b where b.author = p_user_id
  union all select 'firstCollections', b.collection_id::text, min(b.at), null from first_book_line b
    where b.author = p_user_id and b.collection_id is not null and not exists (
      select 1 from public.documents other join public.images i on i.document_id = other.id
      join public.face_captures f on f.image_id = i.id join public.regions a on a.capture_id = f.id
      join public.lines l on l.region_id = a.id and l.is_verified
      join public.line_transcriptions t on t.line_id = l.id and t.is_current and t.is_verified
      where other.collection_id = b.collection_id and t.source = 'human' and t.created_by is not null
        and (coalesce(l.verified_at, t.created_at), other.id) < (b.at, b.document_id)
    ) group by b.collection_id
  union all select 'firstParishes', b.place_id::text, min(b.at), null from first_book_line b
    where b.author = p_user_id and b.place_id is not null and not exists (
      select 1 from public.collections co join public.documents other on other.collection_id = co.id
      join public.images i on i.document_id = other.id join public.face_captures f on f.image_id = i.id
      join public.regions a on a.capture_id = f.id join public.lines l on l.region_id = a.id and l.is_verified
      join public.line_transcriptions t on t.line_id = l.id and t.is_current and t.is_verified
      where co.place_id = b.place_id and t.source = 'human' and t.created_by is not null
        and (not p_public_only or not co.is_private)
        and (coalesce(l.verified_at, t.created_at), other.id) < (b.at, b.document_id)
    ) group by b.place_id
  union all select 'discussions', d.id::text, d.created_at, d.category_key
    from public.community_discussion_cards d where d.author_id = p_user_id and d.hidden_at is null
  union all select 'helpfulAnswers', d.id::text,
    coalesce((select min(e.created_at) from public.community_solution_events e
              where e.discussion_id = d.id and e.reply_id = a.id), a.created_at), d.category_key
    from public.community_replies a join public.community_discussion_cards d on d.accepted_reply_id = a.id
      and d.id = a.discussion_id
    where a.author_id = p_user_id and a.parent_id is null and d.author_id <> p_user_id
      and a.hidden_at is null and d.hidden_at is null and public.community_document_visible(d.document_id)
  union all select 'solvedQuestions', d.id::text, d.created_at, d.category_key
    from public.community_discussion_cards d join public.community_replies a on a.id = d.accepted_reply_id and a.discussion_id = d.id
    where d.author_id = p_user_id and d.hidden_at is null and a.hidden_at is null and a.parent_id is null
      and a.author_id <> p_user_id and public.community_document_visible(d.document_id);
$$;

-- A migração 078 acrescenta as evidências históricas com atribuição independente.
create function public.researcher_historical_evidence(p_user_id uuid, p_public_only boolean)
returns table (metric text, target_key text, credited_at timestamptz, category text)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if to_regclass('public.historical_evidence') is null then
    return;
  end if;
  return query
  with evidence as materialized (
    select e.* from public.historical_evidence e
    left join public.records r on r.id = e.record_id left join public.images i on i.id = e.page_id
    where e.created_by = p_user_id and e.validation_status = 'approved'
      and e.certainty = 'explicit' and e.approved_at is not null
      and (not p_public_only or ((e.record_id is null or public.researcher_document_visible(r.document_id))
                          and (e.page_id is null or public.researcher_document_visible(i.document_id))))
  )
  select 'familyRelations'::text, e.id::text, e.approved_at, e.relation_type from evidence e where e.kind = 'family'
  union all select 'reconstructedFamilies', e.person_id::text, max(e.approved_at), null from evidence e
    where e.kind = 'family' and e.relation_type = 'parent' group by e.person_id
    having count(distinct e.related_person_id) >= 2
  union all select 'socialRelations', e.id::text, e.approved_at, e.relation_type from evidence e where e.kind = 'social'
  union all select 'placeRelations', e.id::text, e.approved_at, e.relation_type from evidence e where e.kind in ('life_place', 'residence')
  union all select 'documentaryRelations', e.id::text, e.approved_at, e.relation_type from evidence e where e.kind = 'documentary'
  union all select 'historicalPlaces', e.place_id::text, min(e.approved_at), null from evidence e
    where e.kind in ('historical_locality', 'historical_name', 'parish_correspondence', 'historical_perimeter') and e.place_id is not null
    group by e.place_id
  union all select 'historicalNames', e.id::text, e.approved_at, null from evidence e where e.kind = 'historical_name'
  union all select 'parishCorrespondences', e.id::text, e.approved_at, null from evidence e where e.kind = 'parish_correspondence'
  union all select 'historicalPerimeters', e.id::text, e.approved_at, null from evidence e where e.kind = 'historical_perimeter';
end;
$$;

create function public.researcher_progress(p_user_id uuid, p_public_only boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with evidence as materialized (
    select * from public.researcher_contribution_evidence(p_user_id, p_public_only)
    union all select * from public.researcher_historical_evidence(p_user_id, p_public_only)
  ), ranked as (
    select e.*, row_number() over (partition by e.metric order by e.credited_at, e.target_key) as n from evidence e
  ), counts as (
    select metric, count(*) as total from evidence group by metric
  )
  select jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(metric, total) from counts), '{}'::jsonb),
    'milestones', coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object(
        'current', coalesce(c.total, 0), 'earnedAt', e.credited_at) order by r.family, r.target, r.key)
      from public.researcher_milestone_rules r left join counts c on c.metric = r.metric
      left join ranked e on e.metric = r.metric and e.n = r.target), '[]'::jsonb)
  );
$$;

create function public.researcher_accuracy_samples(p_user_id uuid, p_public_only boolean)
returns table (line_id uuid, assessed_at timestamptz, category text, accuracy numeric,
               reviewed_text text, submitted_text text)
language sql stable security invoker set search_path = '' as $$
  with readings as (
    select t.line_id, t.id as transcription_id, t.text, t.created_at, 0 as priority
    from public.line_transcriptions t where t.created_by = p_user_id and t.source = 'human'
    union all
    select e.line_id, t.id, t.text, e.created_at, 1
    from public.line_validation_events e join public.line_transcriptions t on t.id = e.transcription_id
    where e.user_id = p_user_id and e.decision = 'confirmed'
  ), live as (
    select distinct on (r.line_id) r.line_id, coalesce(l.verified_at, t.created_at) as assessed_at,
           t.text as reviewed_text, r.text as submitted_text
    from readings r join public.lines l on l.id = r.line_id and l.is_verified
    join public.line_transcriptions t on t.line_id = l.id and t.is_current and t.is_verified and t.source = 'human'
    where r.transcription_id <> t.id and r.created_at <= t.created_at and nullif(btrim(t.text), '') is not null
      and (t.author_level = 'admin' or exists (
        select 1 from public.line_validation_events e where e.transcription_id = t.id
          and e.user_level = 'admin' and e.decision = 'confirmed' and e.user_id <> p_user_id
      ))
    order by r.line_id, r.priority, r.created_at desc, r.transcription_id
  ), observations as (
    select a.line_id, a.created_at as assessed_at, a.accuracy,
      null::text as reviewed_text, null::text as submitted_text, 1 as priority
    from public.calibration_attempts a where a.user_id = p_user_id and a.compared_chars > 0
    union all
    select r.line_id, r.reviewed_at, null::numeric, r.reviewed_text, r.submitted_text, 0
    from public.admin_line_reviews r where r.contributor_id = p_user_id
      and nullif(btrim(r.reviewed_text), '') is not null
    union all
    select l.line_id, l.assessed_at, null::numeric, l.reviewed_text, l.submitted_text, 2 from live l
  )
  select distinct on (o.line_id) o.line_id, o.assessed_at, coalesce(r.record_type, 'unclassified'),
         o.accuracy, o.reviewed_text, o.submitted_text
  from observations o join public.lines l on l.id = o.line_id join public.regions a on a.id = l.region_id
  join public.face_captures f on f.id = a.capture_id join public.images i on i.id = f.image_id
  left join public.records r on r.id = a.record_id
  where not p_public_only or public.researcher_document_visible(i.document_id)
  order by o.line_id, o.priority, o.assessed_at;
$$;

create function public.researcher_specialty_evidence(p_user_id uuid, p_public_only boolean)
returns table (specialty text, evidence_count bigint)
language sql stable security invoker set search_path = '' as $$
  with evidence as (
    select * from public.researcher_contribution_evidence(p_user_id, p_public_only)
    union all select * from public.researcher_historical_evidence(p_user_id, p_public_only)
  )
  select s.specialty, count(distinct e.target_key) from evidence e
  join (values ('transcription', 'confirmedLines'), ('review', 'acceptedCorrections'), ('review', 'approvedReviews'),
    ('paleography', 'paleography'), ('genealogy', 'familyRelations'), ('social-history', 'socialRelations'),
    ('historical-geography', 'historicalPlaces'), ('historical-research', 'documentaryRelations'),
    ('community', 'helpfulAnswers'), ('baptisms', 'baptisms'), ('marriages', 'marriages'), ('deaths', 'deaths')
  ) as s(specialty, metric) on s.metric = e.metric
  group by s.specialty;
$$;

create function public.researcher_directory(p_query text, p_specialty text, p_offset integer, p_limit integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as materialized (
    select p.user_id, p.display_name, p.handle, p.avatar_updated_at, p.researcher_visibility,
           p.researcher_show_contributions, p.researcher_primary_specialty
    from public.workspace_profiles p
    where p.researcher_visibility = 'public' and (coalesce(p_query, '') = ''
      or strpos(lower(p.display_name), lower(p_query)) > 0 or strpos(lower(p.handle), lower(p_query)) > 0)
      and (p_specialty is null or (p.researcher_show_contributions and exists (
        select 1 from public.researcher_specialty_evidence(p.user_id, true) e where e.specialty = p_specialty
      )))
  ), slice as (
    select * from matches order by lower(display_name), user_id
      limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0)
  )
  select jsonb_build_object('items', coalesce(jsonb_agg(to_jsonb(s) order by lower(s.display_name), s.user_id), '[]'::jsonb),
                            'total', (select count(*) from matches)) from slice s;
$$;

create function public.researcher_card_specialties(p_user_ids uuid[])
returns table (user_id uuid, specialty text, evidence_count bigint)
language sql stable security invoker set search_path = '' as $$
  select p.user_id, e.specialty, e.evidence_count from public.workspace_profiles p
  cross join lateral public.researcher_specialty_evidence(p.user_id, true) e
  where p.user_id = any(p_user_ids) and p.researcher_visibility = 'public' and p.researcher_show_contributions;
$$;

create function public.researcher_follow(p_follower uuid, p_researcher uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_follower = p_researcher then
    return false;
  end if;
  perform 1 from public.workspace_profiles
    where user_id = p_researcher and researcher_visibility = 'public' for share;
  if not found then
    return false;
  end if;
  insert into public.researcher_follows (follower_id, researcher_id) values (p_follower, p_researcher)
  on conflict do nothing;
  return true;
end;
$$;

create function public.researcher_activity(p_user_id uuid)
returns table (day date, total bigint)
language sql stable security invoker set search_path = '' as $$
  with targets as (
    select (w.created_at at time zone 'UTC')::date as day, 'page:' || w.page_id::text as target
    from public.workspace_changes w where w.user_id = p_user_id
      and w.created_at >= date_trunc('day', now(), 'UTC') - interval '27 days'
    union
    select (v.created_at at time zone 'UTC')::date, 'page:' || v.page_id::text
    from public.line_validation_events v where v.user_id = p_user_id
      and v.created_at >= date_trunc('day', now(), 'UTC') - interval '27 days'
  )
  select day, count(*) from targets group by day order by day;
$$;

revoke all on function public.researcher_document_visible(uuid), public.researcher_contribution_evidence(uuid, boolean),
  public.researcher_historical_evidence(uuid, boolean), public.researcher_progress(uuid, boolean),
  public.researcher_accuracy_samples(uuid, boolean), public.researcher_activity(uuid),
  public.researcher_specialty_evidence(uuid, boolean), public.researcher_directory(text, text, integer, integer),
  public.researcher_card_specialties(uuid[]), public.researcher_follow(uuid, uuid) from public, anon, authenticated;
grant execute on function public.researcher_document_visible(uuid), public.researcher_contribution_evidence(uuid, boolean),
  public.researcher_historical_evidence(uuid, boolean), public.researcher_progress(uuid, boolean),
  public.researcher_accuracy_samples(uuid, boolean), public.researcher_activity(uuid),
  public.researcher_specialty_evidence(uuid, boolean), public.researcher_directory(text, text, integer, integer),
  public.researcher_card_specialties(uuid[]), public.researcher_follow(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
commit;
