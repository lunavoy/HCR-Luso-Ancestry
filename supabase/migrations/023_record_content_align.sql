-- 023_record_content_align.sql — alinha record_content ao schema do backend.
--
-- A tabela existia num formato anterior à migration 017 e o
-- "create table if not exists" não a alterou, então faltam colunas que o
-- código de validação grava (PUT /records/:id/content e /mentions):
-- place, full_transcription, sections, source, is_verified.
-- record_number/diocese foram removidos do modelo na migration 018 —
-- se existirem aqui, ficam inertes (o código não os escreve).

alter table public.record_content
  add column if not exists place text,
  add column if not exists full_transcription text,
  add column if not exists sections jsonb,
  add column if not exists source text,
  add column if not exists is_verified boolean not null default false;
