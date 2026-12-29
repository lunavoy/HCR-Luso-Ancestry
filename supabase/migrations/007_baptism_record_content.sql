-- Conteúdo estruturado + transcrição completa de um registro de batismo.
-- 1:1 com records (record_id unique). full_transcription reúne TODOS os
-- elementos textuais da(s) página(s) do registro — título, corpo, anotações
-- laterais, assinaturas — na ordem de leitura; sections guarda o texto por
-- região (zone_type) para preservar a organização.
-- Campos estruturados guardam a grafia original do documento (treino da IA
-- de sintaxe: nomes, datas, papéis).

create table if not exists public.baptism_record_content (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null unique references public.records(id) on delete cascade,

  -- Transcrição completa organizada
  full_transcription text,
  sections jsonb,
  record_number text,

  -- Datas (grafia original; ex.: "1 de fevereiro de 1903")
  baptism_datetime text,
  birth_datetime text,

  -- Batizado
  baptized_given_name text,
  baptized_gender text,

  -- Pai
  father_name text,
  father_origin text,
  father_residence text,
  father_occupation text,

  -- Mãe
  mother_name text,
  mother_origin text,
  mother_residence text,
  mother_occupation text,

  family_residence text,

  -- Avós
  paternal_grandfather text,
  paternal_grandmother text,
  maternal_grandfather text,
  maternal_grandmother text,
  paternal_grandfather_origin text,
  paternal_grandmother_origin text,
  maternal_grandfather_origin text,
  maternal_grandmother_origin text,

  -- Padrinhos e testemunhas
  godfather_name text,
  godmother_name text,
  witness_a text,
  witness_b text,

  -- Celebrante e local
  priest_name text,
  parish text,
  place text,
  diocese text,

  legitimacy_status text,
  additional_people text,
  additional_information text,

  source text not null default 'human' check (source in ('human', 'ai', 'mixed')),
  is_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists baptism_record_content_record_idx
  on public.baptism_record_content (record_id);

alter table public.baptism_record_content enable row level security;

commit;
