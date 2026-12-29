-- Perícia: etapa própria (nível Vinho) para o exame do documento físico.
-- Classificação da imagem/folha, conservação, validade e detalhes técnicos,
-- com polígonos próprios — independente de regiões, linhas e palavras.
--
-- Aplicar manualmente no SQL Editor. A migração:
--   1. cria page_examinations, page_examination_marks e o histórico;
--   2. copia images.physical_metadata/layout para page_examinations;
--   3. copia as regiões de observação física (dano, mancha, rasura…)
--      para page_examination_marks, preservando o id de origem;
--   4. remove essas regiões, seus tipos e as colunas antigas de images.
-- Tudo numa transação: qualquer falha desfaz a migração inteira.
begin;

create table public.page_examinations (
  image_id uuid primary key references public.images(id) on delete cascade,
  -- O que a imagem mostra: uma face, livro aberto, parte ou detalhe.
  layout text not null default 'unknown'
    check (layout in ('unknown', 'single_face', 'spread', 'partial', 'detail')),
  -- Uma entrada por face visível: {position, side, leaf_kind, content}.
  faces jsonb not null default '[]'::jsonb check (jsonb_typeof(faces) = 'array'),
  support_material text not null default 'unknown'
    check (support_material in ('unknown', 'paper', 'parchment', 'card', 'other')),
  conservation text not null default 'unknown'
    check (conservation in ('unknown', 'good', 'fair', 'poor', 'critical')),
  legibility_impact text not null default 'unknown'
    check (legibility_impact in ('unknown', 'none', 'partial', 'severe')),
  authenticity text not null default 'unverified'
    check (authenticity in ('unverified', 'original', 'certified_copy', 'copy', 'reproduction', 'doubtful')),
  digitization_quality text not null default 'unknown'
    check (digitization_quality in ('unknown', 'good', 'acceptable', 'poor')),
  support_notes text not null default '' check (length(support_notes) <= 4000),
  condition_notes text not null default '' check (length(condition_notes) <= 4000),
  margin_notes text not null default '' check (length(margin_notes) <= 4000),
  technical_notes text not null default '' check (length(technical_notes) <= 4000),
  validity_notes text not null default '' check (length(validity_notes) <= 4000),
  status text not null default 'draft' check (status in ('draft', 'validated')),
  revision integer not null default 1 check (revision > 0),
  created_by uuid,
  updated_by uuid,
  validated_by uuid,
  validated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.page_examination_marks (
  id uuid primary key default gen_random_uuid(),
  image_id uuid not null references public.images(id) on delete cascade,
  kind text not null check (kind in (
    'tear', 'hole', 'stain', 'water_damage', 'foxing', 'ink_corrosion', 'fading',
    'bleed_through', 'erasure', 'fold', 'gutter', 'margin', 'page_surface', 'ruling',
    'watermark', 'insect_damage', 'mold', 'repair', 'adhesive', 'damage',
    'digitization_artifact', 'other')),
  severity text not null default 'unknown'
    check (severity in ('unknown', 'light', 'moderate', 'severe')),
  affects_text boolean not null default false,
  -- Mesmo espaço de coordenadas das regiões: pixels da imagem original.
  polygon jsonb not null check (jsonb_typeof(polygon) = 'array' and jsonb_array_length(polygon) >= 3),
  notes text not null default '' check (length(notes) <= 4000),
  origin text not null default 'human' check (origin in ('human', 'migrated', 'auto_suggestion')),
  -- Procedência das marcas copiadas da antiga etapa de regiões.
  source_region_id uuid unique,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index page_examination_marks_image_idx on public.page_examination_marks(image_id) where deleted_at is null;

create table public.page_examination_history (
  id bigint generated always as identity primary key,
  image_id uuid not null,
  entity text not null check (entity in ('examination', 'mark')),
  entity_id uuid not null,
  operation text not null check (operation in ('create', 'update', 'validate', 'delete', 'migrate')),
  changed_by uuid,
  changed_at timestamptz not null default now(),
  snapshot jsonb not null
);
create index page_examination_history_image_idx on public.page_examination_history(image_id, changed_at desc);

-- A API FastAPI autenticada é o único ponto de acesso.
alter table public.page_examinations enable row level security;
alter table public.page_examination_marks enable row level security;
alter table public.page_examination_history enable row level security;
revoke all on public.page_examinations, public.page_examination_marks, public.page_examination_history
  from public, anon, authenticated;
grant select, insert, update on public.page_examinations, public.page_examination_marks to service_role;
grant select, insert on public.page_examination_history to service_role;
grant usage, select on sequence public.page_examination_history_id_seq to service_role;

-- 2. Descrição física da página → Perícia.
insert into public.page_examinations (image_id, layout, faces, support_notes, condition_notes, margin_notes)
select i.id,
  coalesce(nullif(i.physical_metadata->>'layout', ''), i.layout, 'unknown'),
  case coalesce(nullif(i.physical_metadata->>'layout', ''), i.layout, 'unknown')
    when 'spread' then jsonb_build_array(
      jsonb_build_object('position', 'left', 'side', coalesce(i.physical_metadata->>'left_side', 'unknown'), 'leaf_kind', 'unknown', 'content', 'unknown'),
      jsonb_build_object('position', 'right', 'side', coalesce(i.physical_metadata->>'right_side', 'unknown'), 'leaf_kind', 'unknown', 'content', 'unknown'))
    else jsonb_build_array(
      jsonb_build_object('position', 'single', 'side', coalesce(i.physical_metadata->>'single_side', 'unknown'), 'leaf_kind', 'unknown', 'content', 'unknown'))
  end,
  left(coalesce(i.physical_metadata->>'support_notes', ''), 4000),
  left(coalesce(i.physical_metadata->>'condition_notes', ''), 4000),
  left(coalesce(i.physical_metadata->>'margin_notes', ''), 4000)
from public.images i
where i.physical_metadata <> '{}'::jsonb or coalesce(i.layout, 'unknown') <> 'unknown';

-- 3. Regiões de observação física → marcas da Perícia.
insert into public.page_examination_marks (image_id, kind, polygon, origin, source_region_id, created_at, updated_at)
select c.image_id,
  case r.region_type when 'DamageZone' then 'damage'
    when 'DigitizationArtefactZone' then 'digitization_artifact' else r.region_type end,
  r.polygon, 'migrated', r.id, r.created_at, r.updated_at
from public.regions r join public.face_captures c on c.id = r.capture_id
where r.region_type in ('damage', 'stain', 'erasure', 'tear', 'hole', 'margin', 'gutter',
  'page_surface', 'bleed_through', 'digitization_artifact', 'ruling', 'DamageZone', 'DigitizationArtefactZone')
  and jsonb_typeof(r.polygon) = 'array' and jsonb_array_length(r.polygon) >= 3;

insert into public.page_examination_history (image_id, entity, entity_id, operation, snapshot)
select image_id, 'examination', image_id, 'migrate', to_jsonb(e) from public.page_examinations e;
insert into public.page_examination_history (image_id, entity, entity_id, operation, snapshot)
select image_id, 'mark', id, 'migrate', to_jsonb(m) from public.page_examination_marks m;

-- Regiões físicas nunca têm linhas; se alguma tiver, a migração é abortada
-- em vez de apagar texto.
do $$ begin
  if exists (select 1 from public.lines l join public.regions r on r.id = l.region_id
    where r.region_type in ('damage', 'stain', 'erasure', 'tear', 'hole', 'margin', 'gutter',
      'page_surface', 'bleed_through', 'digitization_artifact', 'ruling', 'DamageZone', 'DigitizationArtefactZone')) then
    raise exception 'Há linhas dentro de regiões físicas; revise-as antes de migrar.';
  end if;
  if exists (select 1 from public.regions r
    where r.region_type in ('damage', 'stain', 'erasure', 'tear', 'hole', 'margin', 'gutter',
      'page_surface', 'bleed_through', 'digitization_artifact', 'ruling', 'DamageZone', 'DigitizationArtefactZone')
    and not exists (select 1 from public.page_examination_marks m where m.source_region_id = r.id)) then
    raise exception 'Alguma região física não foi copiada para a Perícia.';
  end if;
end $$;

-- 4. Remoção dos resquícios na segmentação.
delete from public.regions where region_type in ('damage', 'stain', 'erasure', 'tear', 'hole', 'margin', 'gutter',
  'page_surface', 'bleed_through', 'digitization_artifact', 'ruling', 'DamageZone', 'DigitizationArtefactZone');
delete from public.region_types where code in ('damage', 'stain', 'erasure', 'tear', 'hole', 'margin', 'gutter',
  'page_surface', 'bleed_through', 'digitization_artifact', 'ruling', 'DamageZone', 'DigitizationArtefactZone');
alter table public.images drop column if exists physical_metadata;
alter table public.images drop column if exists layout;

comment on table public.page_examinations is
  'Perícia: exame do documento físico (classificação da folha, conservação, validade, detalhes técnicos). Independente da segmentação.';
comment on table public.page_examination_marks is
  'Perícia: polígonos de características físicas (rasgos, manchas, margens…). Nunca são regiões de texto nem recebem linhas.';
notify pgrst, 'reload schema';
commit;
