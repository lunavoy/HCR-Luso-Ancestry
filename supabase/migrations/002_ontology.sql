-- 002_ontology.sql — Modelo de dados e ontologia do documento (v0.1)
-- Camadas: suporte físico (collections/documents/leaves/faces/images/face_captures),
-- layout (zones/lines/line_transcriptions/words/word_conditions/word_irregularities)
-- e significado (records/record_parts/mentions/mention_words/mention_links).
-- As anotações antigas (tabela annotations, modelo raso) são descartadas.

begin;

-- ============================================================
-- 0. Limpeza do modelo anterior
-- ============================================================

drop view if exists public.v_training_lines;
drop table if exists public.annotations;

-- images é a antiga pages: renomeia tabela e coluna de ordem.
alter table public.pages rename to images;
alter table public.images rename column page_number to digital_order;
alter table public.images drop column if exists pagexml_path;
alter table public.images
  add column if not exists layout text not null default 'unknown'
    check (layout in ('unknown', 'single_face', 'spread', 'partial', 'detail'));

alter table public.documents
  add column if not exists numbering_scheme text
    check (numbering_scheme in ('folio', 'page', 'none', 'mixed')),
  add column if not exists sides_default text not null default 'unknown'
    check (sides_default in ('both', 'front_only', 'unknown'));

-- ============================================================
-- 1. Vocabulários (tabelas, não CHECK fixo)
-- ============================================================

create table if not exists public.leaf_kinds (
  code text primary key,
  label_pt text not null,
  description text
);

create table if not exists public.zone_types (
  code text primary key,
  label_pt text not null,
  has_text boolean,
  transcribe boolean,
  relation text,
  phase int not null default 1,
  active boolean not null default true,
  escriptorium_name text
);

create table if not exists public.line_types (
  code text primary key,
  label_pt text not null,
  phase int not null default 1,
  active boolean not null default true
);

create table if not exists public.condition_types (
  code text primary key,
  label_pt text not null,
  description text
);

create table if not exists public.irregularity_types (
  code text primary key,
  label_pt text not null,
  description text
);

create table if not exists public.record_types (
  code text primary key,
  label_pt text not null,
  structured_table text
);

create table if not exists public.mention_classes (
  code text primary key,
  label_pt text not null
);

create table if not exists public.mention_roles (
  code text primary key,
  class text not null references public.mention_classes(code),
  record_type text not null references public.record_types(code),
  label_pt text not null,
  target_column text,
  seq_allowed boolean not null default false
);

insert into public.leaf_kinds (code, label_pt, description) values
  ('cover', 'Capa', 'capa anterior; a frente é o exterior, o verso é o interior'),
  ('back_cover', 'Contracapa', 'capa posterior'),
  ('flyleaf', 'Guarda', 'folha de guarda'),
  ('leaf', 'Folha', 'folha do miolo: registros, título, em branco'),
  ('loose', 'Avulso', 'papel solto ou inserido'),
  ('unclassified', 'Sem classificação', 'padrão quando não se sabe'),
  ('other', 'Outro', 'casos não previstos')
on conflict (code) do nothing;

insert into public.zone_types
  (code, label_pt, has_text, transcribe, relation, phase, active, escriptorium_name) values
  ('MainZone', 'Corpo do texto', true, true, 'contém os registros', 1, true, 'MainZone'),
  ('MarginTextZone', 'Nota à margem', true, true, 'comenta ou intitula um registro', 1, true, 'MarginTextZone'),
  ('RunningTitleZone', 'Título corrente, cabeçalho', true, true, 'descreve a face ou a seção', 1, true, 'RunningTitleZone'),
  ('TitlePageZone', 'Folha de título', true, true, 'descreve o documento ou a folha', 1, true, 'TitlePageZone'),
  ('NumberingZone', 'Numeração da folha ou da página', true, true, 'define a face', 1, true, 'NumberingZone'),
  ('StampZone', 'Carimbo', false, false, 'nenhuma', 1, true, 'StampZone'),
  ('SealZone', 'Selo', false, false, 'nenhuma', 1, true, 'SealZone'),
  ('GraphicZone', 'Imagem, desenho, ornamento', false, false, 'nenhuma', 1, true, 'GraphicZone'),
  ('DamageZone', 'Dano físico (mancha, rasgo, furo, corrosão da tinta)', false, false, 'nenhuma', 1, true, 'DamageZone'),
  ('DigitizationArtefactZone', 'Defeito da digitalização (régua, dedo, borda, cartão de cor)', false, false, 'nenhuma', 1, true, 'DigitizationArtefactZone'),
  ('unclassified', 'Não classificada', null, null, 'provisório', 1, true, null),
  ('DropCapitalZone', 'Capital ornamentada', true, false, 'início de registro', 2, true, null),
  ('QuireMarksZone', 'Reclamos, marcas de caderno', true, false, 'nenhuma', 2, true, null),
  ('TableZone', 'Tabela, índice', true, true, 'nenhuma', 2, true, 'TableZone')
on conflict (code) do nothing;

insert into public.line_types (code, label_pt, phase, active) values
  ('DefaultLine', 'Linha comum', 1, true),
  ('HeadingLine', 'Linha de título', 1, true),
  ('InterlinearLine', 'Entrelinha', 1, true),
  ('SignatureLine', 'Assinatura', 1, true),
  ('DropCapitalLine', 'Linha de capital', 2, true)
on conflict (code) do nothing;

insert into public.condition_types (code, label_pt, description) values
  ('abbreviated', 'Abreviada', 'palavra abreviada; guarda-se expansion'),
  ('struck_through', 'Rasurada', 'riscada ou apagada, mas ainda legível'),
  ('overwritten', 'Sobrescrita', 'escrita por cima de outra'),
  ('damaged', 'Danificada', 'prejudicada por dano físico'),
  ('split_start', 'Início de palavra partida', 'a palavra continua na linha seguinte'),
  ('split_end', 'Fim de palavra partida', 'continuação da palavra da linha anterior')
on conflict (code) do nothing;

insert into public.irregularity_types (code, label_pt, description) values
  ('diacritic_misplaced', 'Acento fora do lugar', 'o sinal está na letra errada'),
  ('diacritic_missing', 'Acento ausente', 'falta o sinal'),
  ('diacritic_extra', 'Acento sobrando', 'sinal onde não cabe'),
  ('punctuation_missing', 'Pontuação ausente', 'falta ponto, vírgula ou outro sinal'),
  ('punctuation_extra', 'Traço ou pontuação sobrando', 'hífen, travessão ou ponto onde não cabe')
on conflict (code) do nothing;

insert into public.record_types (code, label_pt, structured_table) values
  ('baptism', 'Batismo', 'RP_Batismos'),
  ('marriage', 'Casamento', null),
  ('death', 'Óbito', null),
  ('term', 'Termo', null),
  ('index', 'Índice', null),
  ('other', 'Outro', null)
on conflict (code) do nothing;

insert into public.mention_classes (code, label_pt) values
  ('person', 'Pessoa'),
  ('date', 'Data'),
  ('time', 'Hora'),
  ('place', 'Lugar'),
  ('attribute', 'Atributo')
on conflict (code) do nothing;

insert into public.mention_roles
  (code, class, record_type, label_pt, target_column, seq_allowed) values
  ('batizado', 'person', 'baptism', 'Batizado', 'nome_batizado', false),
  ('batizado_full', 'person', 'baptism', 'Batizado (nome completo)', 'nome_completo_batizado', false),
  ('pai', 'person', 'baptism', 'Pai', 'nome_pai', false),
  ('mae', 'person', 'baptism', 'Mãe', 'nome_mae', false),
  ('avo_paterno', 'person', 'baptism', 'Avô paterno', 'nome_p_avo_pat', false),
  ('avo_paterna', 'person', 'baptism', 'Avó paterna', 'nome_m_avo_pat', false),
  ('avo_materno', 'person', 'baptism', 'Avô materno', 'nome_p_avo_mat', false),
  ('avo_materna', 'person', 'baptism', 'Avó materna', 'nome_m_avo_mat', false),
  ('padrinho', 'person', 'baptism', 'Padrinho', 'padrinho_a', true),
  ('testemunha', 'person', 'baptism', 'Testemunha', 'testemunha_a', true),
  ('padre', 'person', 'baptism', 'Padre', 'padre_responsavel', false),
  ('data_batismo', 'date', 'baptism', 'Data do batismo', 'data_batismo', false),
  ('data_nascimento', 'date', 'baptism', 'Data de nascimento', 'data_nascimento', false),
  ('hora_batismo', 'time', 'baptism', 'Hora do batismo', 'hora_batismo', false),
  ('hora_nascimento', 'time', 'baptism', 'Hora de nascimento', 'hora_nascimento', false),
  ('local_batismo', 'place', 'baptism', 'Local do batismo', 'local_batismo', false),
  ('local_nascimento', 'place', 'baptism', 'Local de nascimento', 'local_nascimento', false),
  ('residencia_pais', 'place', 'baptism', 'Residência dos pais', 'residencia_pais', false),
  ('naturalidade', 'place', 'baptism', 'Naturalidade', null, true)
on conflict (code) do nothing;

-- ============================================================
-- 2. Suporte físico
-- ============================================================

create table if not exists public.leaves (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  physical_order int not null,
  kind text not null default 'unclassified' references public.leaf_kinds(code),
  sides_used text not null default 'unknown'
    check (sides_used in ('both', 'front_only', 'unknown')),
  inserted_after_leaf_id uuid references public.leaves(id),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists leaves_doc_order_uq
  on public.leaves (document_id, physical_order) where kind <> 'loose';

create table if not exists public.faces (
  id uuid primary key default gen_random_uuid(),
  leaf_id uuid not null references public.leaves(id) on delete cascade,
  side text not null check (side in ('front', 'back')),
  content_state text not null default 'unknown'
    check (content_state in ('unknown', 'written', 'blank')),
  written_number_zone_id uuid,
  written_number_text text,
  reference_label text,
  reference_source text check (reference_source in ('written', 'derived', 'inferred', 'manual')),
  reference_status text not null default 'unconfirmed'
    check (reference_status in ('unconfirmed', 'confirmed', 'conflict')),
  layout_status text not null default 'pending'
    check (layout_status in ('pending', 'in_review', 'reviewed')),
  transcription_status text not null default 'pending'
    check (transcription_status in ('pending', 'in_review', 'reviewed')),
  semantic_status text not null default 'pending'
    check (semantic_status in ('pending', 'in_review', 'reviewed')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (leaf_id, side)
);

create table if not exists public.face_captures (
  id uuid primary key default gen_random_uuid(),
  face_id uuid not null references public.faces(id) on delete cascade,
  image_id uuid not null references public.images(id) on delete cascade,
  position text not null default 'single' check (position in ('single', 'left', 'right')),
  coverage text not null default 'full' check (coverage in ('full', 'partial')),
  area_polygon jsonb,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (face_id, image_id)
);
create unique index if not exists face_captures_primary_uq
  on public.face_captures (face_id) where is_primary;

-- ============================================================
-- 3. Layout
-- ============================================================

create table if not exists public.zones (
  id uuid primary key default gen_random_uuid(),
  capture_id uuid not null references public.face_captures(id) on delete cascade,
  zone_type text not null default 'unclassified' references public.zone_types(code),
  suggested_type text,
  polygon jsonb not null,
  original_polygon jsonb,
  reading_order int,
  source_xml_id text,
  origin text not null default 'auto_segmentation'
    check (origin in ('auto_segmentation', 'auto_word_split', 'auto_htr', 'auto_suggestion', 'human')),
  is_verified boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists zones_capture_xml_uq
  on public.zones (capture_id, source_xml_id) where source_xml_id is not null;
create index if not exists zones_capture_idx on public.zones (capture_id, reading_order);

create table if not exists public.lines (
  id uuid primary key default gen_random_uuid(),
  zone_id uuid not null references public.zones(id) on delete cascade,
  line_type text not null default 'DefaultLine' references public.line_types(code),
  polygon jsonb not null,
  baseline jsonb not null,
  original_polygon jsonb,
  original_baseline jsonb,
  reading_order int,
  source_xml_id text,
  origin text not null default 'auto_segmentation'
    check (origin in ('auto_segmentation', 'auto_word_split', 'auto_htr', 'auto_suggestion', 'human')),
  is_verified boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists lines_zone_xml_uq
  on public.lines (zone_id, source_xml_id) where source_xml_id is not null;
create index if not exists lines_zone_idx on public.lines (zone_id, reading_order);

create table if not exists public.line_transcriptions (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references public.lines(id) on delete cascade,
  text text not null,
  source text not null check (source in ('import', 'htr', 'human')),
  model_name text,
  confidence numeric,
  is_current boolean not null default false,
  is_verified boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists line_transcriptions_current_uq
  on public.line_transcriptions (line_id) where is_current;

create table if not exists public.words (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references public.lines(id) on delete cascade,
  seq int not null,
  polygon jsonb not null,
  token_kind text not null default 'word' check (token_kind in ('word', 'numeral', 'symbol')),
  text text,
  normalized_text text,
  expansion text,
  legibility text check (legibility in ('legible', 'partial', 'illegible')),
  char_start int,
  char_end int,
  origin text not null default 'auto_word_split'
    check (origin in ('auto_segmentation', 'auto_word_split', 'auto_htr', 'auto_suggestion', 'human')),
  is_verified boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (line_id, seq)
);
create index if not exists words_line_idx on public.words (line_id, seq);

create table if not exists public.word_conditions (
  word_id uuid not null references public.words(id) on delete cascade,
  condition_code text not null references public.condition_types(code),
  primary key (word_id, condition_code)
);

create table if not exists public.word_irregularities (
  word_id uuid not null references public.words(id) on delete cascade,
  irregularity_code text not null references public.irregularity_types(code),
  confirmed boolean not null default false,
  primary key (word_id, irregularity_code)
);

-- ============================================================
-- 4. Significado
-- ============================================================

create table if not exists public.records (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  record_type text not null references public.record_types(code),
  record_label text,
  completeness text not null default 'complete'
    check (completeness in ('complete', 'cut_start', 'cut_end', 'fragment')),
  extraction_status text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists records_document_idx on public.records (document_id);

create table if not exists public.record_parts (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.records(id) on delete cascade,
  seq int not null,
  role text not null default 'body'
    check (role in ('body', 'margin_heading', 'margin_note', 'signature', 'addendum')),
  start_line_id uuid not null references public.lines(id) on delete restrict,
  start_offset int,
  end_line_id uuid not null references public.lines(id) on delete restrict,
  end_offset int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (record_id, seq)
);
create index if not exists record_parts_line_idx on public.record_parts (start_line_id);

create table if not exists public.mentions (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.records(id) on delete cascade,
  class text not null references public.mention_classes(code),
  role text references public.mention_roles(code),
  seq int,
  relates_to_mention_id uuid references public.mentions(id),
  normalized_value jsonb,
  origin text not null default 'human'
    check (origin in ('auto_segmentation', 'auto_word_split', 'auto_htr', 'auto_suggestion', 'human')),
  is_verified boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mentions_record_idx on public.mentions (record_id, seq);

create table if not exists public.mention_words (
  mention_id uuid not null references public.mentions(id) on delete cascade,
  word_id uuid not null references public.words(id) on delete restrict,
  seq int not null,
  primary key (mention_id, word_id)
);

create table if not exists public.mention_links (
  id uuid primary key default gen_random_uuid(),
  mention_id uuid not null references public.mentions(id) on delete cascade,
  target_table text not null check (target_table in
    ('PER_Pessoas', 'LOC_Freguesias', 'LOC_Concelhos', 'LOC_Distritos', 'LOC_Locais')),
  target_id uuid not null,
  status text not null default 'suggested'
    check (status in ('suggested', 'confirmed', 'rejected')),
  confirmed_by uuid,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mention_links_mention_idx on public.mention_links (mention_id);

-- faces.written_number_zone_id aponta para zones (criada acima).
alter table public.faces
  add constraint faces_written_number_zone_fkey
  foreign key (written_number_zone_id) references public.zones(id);

-- ============================================================
-- 5. Gatilhos de integridade
-- ============================================================

-- Z1/I1: linha só em zona com has_text = true (null = indefinido, permitido).
create or replace function public.lines_require_text_zone() returns trigger
language plpgsql set search_path = '' as $$
declare
  has_text boolean;
begin
  select zt.has_text into has_text
  from public.lines l
  join public.zones z on z.id = l.zone_id
  join public.zone_types zt on zt.code = z.zone_type
  where l.id = new.id;
  if has_text is false then
    raise exception 'Linha não pode pertencer a zona sem texto (%)', new.zone_id;
  end if;
  return new;
end
$$;

drop trigger if exists lines_require_text_zone on public.lines;
create trigger lines_require_text_zone before insert or update on public.lines
for each row execute function public.lines_require_text_zone();

-- I3: geometria original é imutável depois da criação.
create or replace function public.original_geometry_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.original_polygon is distinct from old.original_polygon
     or new.original_baseline is distinct from old.original_baseline then
    raise exception 'original_polygon/original_baseline são imutáveis';
  end if;
  return new;
end
$$;

drop trigger if exists zones_original_immutable on public.zones;
create trigger zones_original_immutable before update on public.zones
for each row execute function public.original_geometry_immutable();

drop trigger if exists lines_original_immutable on public.lines;
create trigger lines_original_immutable before update on public.lines
for each row execute function public.original_geometry_immutable();

-- I4: irregularidade exige normalized_text na palavra.
create or replace function public.irregularity_requires_normalized() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.words w
    where w.id = new.word_id and w.normalized_text is not null
  ) then
    raise exception 'Escrita irregular exige words.normalized_text preenchido';
  end if;
  return new;
end
$$;

drop trigger if exists word_irregularities_require_normalized on public.word_irregularities;
create trigger word_irregularities_require_normalized before insert or update
on public.word_irregularities for each row
execute function public.irregularity_requires_normalized();

-- updated_at genérico nas tabelas novas.
do $$
declare t text;
begin
  foreach t in array array[
    'leaves','faces','face_captures','zones','lines','words',
    'records','record_parts','mentions','mention_links'
  ] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format(
      'create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()',
      t, t);
  end loop;
end $$;

-- RLS ativo em tudo; acesso somente via FastAPI com chave secreta.
do $$
declare t text;
begin
  foreach t in array array[
    'leaves','faces','face_captures','zones','lines','line_transcriptions','words',
    'word_conditions','word_irregularities','records','record_parts','mentions',
    'mention_words','mention_links',
    'leaf_kinds','zone_types','line_types','condition_types','irregularity_types',
    'record_types','mention_classes','mention_roles'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

commit;
