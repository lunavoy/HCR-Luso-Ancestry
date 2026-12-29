-- Aplicação manual no SQL Editor, conforme AGENTS.md.
-- Vocabulário aditivo: não reclassifica nem altera vínculos ou geometria existentes.
begin;

insert into public.record_types (code, label_pt, structured_table) values
  ('opening_term', 'Termo de abertura', null),
  ('closing_term', 'Termo de encerramento', null),
  ('book_index', 'Índice do livro', null)
on conflict (code) do nothing;

insert into public.region_types (code, label_pt, has_text, transcribe, relation, phase, active) values
  ('record_number', 'Número do registro', true, true, 'componente documental', 1, true),
  ('heading', 'Título do registro', true, true, 'componente documental', 1, true),
  ('marginal_note', 'Nota marginal', true, true, 'componente documental', 1, true),
  ('annotation', 'Anotação', true, true, 'componente documental', 1, true),
  ('date_annotation', 'Anotação de data', true, true, 'componente documental', 1, true),
  ('folio_number', 'Número do fólio', true, true, 'contexto da página', 1, true),
  ('page_heading', 'Cabeçalho da página', true, true, 'contexto da página', 1, true),
  ('page_annotation', 'Anotação da página', true, true, 'contexto da página', 1, true),
  ('cover_title', 'Título da capa', true, true, 'contexto do livro', 1, true),
  ('opening_term', 'Termo de abertura', true, true, 'unidade documental do livro', 1, true),
  ('closing_term', 'Termo de encerramento', true, true, 'unidade documental do livro', 1, true),
  ('book_index', 'Índice do livro', true, true, 'unidade documental do livro', 1, true),
  ('book_metadata', 'Metadados do livro', true, true, 'contexto do livro', 1, true)
on conflict (code) do nothing;

commit;
