-- 017_normalization.sql — normalização do schema antes do treino.
--
-- 1. Tabelas legadas de genealogia (criadas fora do app) → prefixo NOUSE_.
-- 2. user_info: sem autenticação ainda — drop.
-- 3. mentions/mention_links/mention_words: trio não utilizado; o sistema
--    único de menções palavra→campo é record_field_mentions.
-- 4. record_parts: drop — a pertinência linha→registro passa a ser
--    regions.record_id (região-mãe + sub-regiões carregam o record_id).
-- 5. Conteúdo estruturado: record_content (comum aos tipos) +
--    <tipo>_record_content (peculiaridades). baptism é recriada só com
--    campos de batismo; marriage e death nascem.
-- 6. v_training_lines não muda: regions.record_id passa a existir em
--    qualquer região do assento, então o join atual já resolve.

-- ---------------------------------------------------------------------------
-- 1. Legadas → NOUSE_
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['Datas', 'PER_Pessoas', 'RP_Batismos', 'especificidade de datas'] loop
    if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relname = t and c.relkind in ('r', 'p')) then
      execute format('alter table public.%I rename to %I', t, 'NOUSE_' || t);
    elsif exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = t and c.relkind = 'v') then
      execute format('alter view public.%I rename to %I', t, 'NOUSE_' || t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Autenticação inexistente
-- ---------------------------------------------------------------------------
drop table if exists public.user_info;

-- ---------------------------------------------------------------------------
-- 3. Trio de menções não utilizado (record_field_mentions é o sistema único)
-- ---------------------------------------------------------------------------
drop table if exists public.mention_words;
drop table if exists public.mention_links;
drop table if exists public.mentions;

-- ---------------------------------------------------------------------------
-- 4. record_parts → regions.record_id
-- ---------------------------------------------------------------------------
-- A membresia passa a ser derivada da hierarquia de regiões: a região do
-- assento (region_type='record') e suas sub-regiões recebem record_id no
-- save. role→region_type da sub-região, member lines→lines.region_id,
-- outline→polygon da região, seq→reading_order.
drop table if exists public.record_parts;

create index if not exists regions_record_idx on public.regions (record_id);

-- ---------------------------------------------------------------------------
-- 5. Conteúdo estruturado: comum + por tipo
-- ---------------------------------------------------------------------------

-- Campos comuns aos três tipos de assento.
-- parish_id: FK para places — a paróquia responsável pela freguesia onde o
-- documento foi escrito (paróquia como região administrativa). parish (texto)
-- guarda o valor bruto mencionado; parish_id é a paróquia resolvida.
create table if not exists public.record_content (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null unique references public.records(id) on delete cascade,
  record_number text,
  event_datetime text,
  place text,
  parish text,
  parish_id uuid references public.places(id),
  diocese text,
  scribe_name text,
  full_transcription text,
  sections jsonb,
  source text,
  is_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Pessoas referidas pelo assento: o "nome do referido" de cada tipo.
-- Batismo e óbito têm 1 linha; casamento tem 2 (uma por noivo/a),
-- diferenciadas por role ('spouse_a'/'spouse_b') e seq.
create table if not exists public.record_persons (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.records(id) on delete cascade,
  seq smallint not null,
  role text,
  name text not null,
  -- Identidade resolvida da pessoa (tabela persons futura — resolução de
  -- entidades). Sem FK ainda: a constraint entra na migration que criar
  -- persons. name guarda sempre a forma literal escrita no manuscrito.
  person_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (record_id, seq)
);
create index if not exists record_persons_record_idx
  on public.record_persons (record_id);

-- Batismo: recriada só com os campos específicos (comuns migraram).
drop table if exists public.baptism_record_content;
create table public.baptism_record_content (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null unique references public.records(id) on delete cascade,
  baptized_gender text,
  legitimacy_status text,
  birth_datetime text,
  birth_place text,
  father_name text,
  father_origin text,
  father_residence text,
  father_occupation text,
  father_civil_status text,
  mother_name text,
  mother_origin text,
  mother_residence text,
  mother_occupation text,
  mother_civil_status text,
  family_residence text,
  parents_marriage_place text,
  paternal_grandfather text,
  paternal_grandmother text,
  maternal_grandfather text,
  maternal_grandmother text,
  paternal_grandfather_origin text,
  paternal_grandmother_origin text,
  maternal_grandfather_origin text,
  maternal_grandmother_origin text,
  godfather_name text,
  godmother_name text,
  godfather_civil_status text,
  godmother_civil_status text,
  witness_a text,
  witness_b text,
  witness_a_civil_status text,
  witness_b_civil_status text,
  additional_people text,
  additional_information text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Casamento.
create table if not exists public.marriage_record_content (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null unique references public.records(id) on delete cascade,
  spouse_a_father_name text,
  spouse_a_mother_name text,
  spouse_a_birth_date text,
  spouse_b_father_name text,
  spouse_b_mother_name text,
  spouse_b_birth_date text,
  witness_a text,
  witness_b text,
  dispensations text,
  regime text,
  additional_information text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Óbito.
create table if not exists public.death_record_content (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null unique references public.records(id) on delete cascade,
  deceased_age text,
  deceased_birth_date text,
  deceased_birth_place text,
  burial_datetime text,
  burial_place text,
  cause_of_death text,
  informant_name text,
  informant_relation text,
  sacraments text,
  additional_information text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- structured_table passa a apontar para as tabelas novas do app
-- (antes apontava para a legada RP_Batismos).
update public.record_types set structured_table = 'baptism_record_content'
  where code = 'baptism';
update public.record_types set structured_table = 'marriage_record_content'
  where code = 'marriage';
update public.record_types set structured_table = 'death_record_content'
  where code = 'death';
