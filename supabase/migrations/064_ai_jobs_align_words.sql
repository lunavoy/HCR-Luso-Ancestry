-- Fila de IA: refazer palavras e sinais pelo texto corrigido (alinhamento forçado).
-- O site enfileira `align_words` para uma página; o worker no PC com a IA
-- (scripts/ai_worker.py) localiza o texto corrigido na imagem e regrava só as
-- palavras ainda automáticas. Aplicar manualmente no SQL Editor.
begin;

alter table public.ai_jobs drop constraint if exists ai_jobs_kind_check;
alter table public.ai_jobs add constraint ai_jobs_kind_check
  check (kind in ('segment_page', 'train', 'align_words'));

alter table public.ai_jobs drop constraint if exists ai_jobs_align_words_page;
alter table public.ai_jobs add constraint ai_jobs_align_words_page
  check (kind <> 'align_words' or page_id is not null);

-- Um pedido por página enquanto o anterior não terminar.
create unique index if not exists ai_jobs_one_active_align
  on public.ai_jobs (page_id) where kind = 'align_words' and status in ('queued', 'running');

commit;
