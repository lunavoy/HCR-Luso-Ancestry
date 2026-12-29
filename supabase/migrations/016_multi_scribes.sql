-- 016_multi_scribes.sql — um livro pode ter mais de um escriba.
--
-- Modelo em dois níveis:
--   document_scribes: quais padres/escribas aparecem no livro (N:N);
--   records.scribe_id: quem redigiu CADA registro (a assinatura no fim do
--   assento). É o nível que permite marcar a transição de pároco no meio do
--   livro e dividir o treino por mão real.
-- documents.scribe_id (015) permanece como "escriba principal" para
-- compatibilidade; os exports usam record → document_scribes → fallback.

create table if not exists public.document_scribes (
  document_id uuid not null references public.documents(id) on delete cascade,
  scribe_id uuid not null references public.scribes(id) on delete cascade,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (document_id, scribe_id)
);

create index if not exists document_scribes_scribe_idx
  on public.document_scribes (scribe_id);

-- Um único escriba primário por livro.
create unique index if not exists document_scribes_one_primary
  on public.document_scribes (document_id) where is_primary;

alter table public.records
  add column if not exists scribe_id uuid references public.scribes(id) on delete set null;

create index if not exists records_scribe_idx on public.records (scribe_id);

-- A view de treino passa a expor o registro e o escriba do registro, para
-- que o split por mão use a etiqueta mais fina disponível.
drop view if exists public.v_training_lines;
create view public.v_training_lines as
select
  l.id,
  fc.image_id as page_id,
  i.storage_bucket,
  i.storage_path,
  i.original_filename,
  i.document_id,
  rec.id as record_id,
  rec.scribe_id as record_scribe_id,
  l.polygon,
  l.baseline,
  t.text as corrected_text,
  t.confidence,
  t.model_name,
  t.source as transcription_source,
  r.region_type,
  l.line_type,
  l.is_verified
from public.lines l
join public.line_transcriptions t on t.line_id = l.id and t.is_current
join public.regions r on r.id = l.region_id
join public.face_captures fc on fc.id = r.capture_id
join public.images i on i.id = fc.image_id
left join public.records rec on rec.id = r.record_id
where t.is_verified;
