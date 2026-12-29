-- STV-05/06 e PER-04: validação de linha por peso e alteração com justificativa.
-- Peso por nível: Videira 2, Cacho 5, Vinho 10 (administração 10). Uma versão
-- fica validada quando a soma dos pesos de pessoas diferentes chega a 10.
-- Linha com dúvida: quem marcou a dúvida não conta para validá-la.
-- Aplicar manualmente no SQL Editor.
begin;

alter table public.line_validation_events
  add column if not exists weight smallint check (weight is null or weight between 0 and 10),
  add column if not exists user_level text check (user_level is null or user_level in ('videira', 'cacho', 'vinho', 'admin'));

alter table public.line_transcriptions
  add column if not exists justification text check (justification is null or length(justification) <= 500),
  add column if not exists author_level text check (author_level is null or author_level in ('videira', 'cacho', 'vinho', 'admin'));

comment on column public.line_validation_events.weight is
  'Peso da confirmação no momento do voto (Videira 2, Cacho 5, Vinho/administração 10). Validada com soma >= 10.';
comment on column public.line_transcriptions.justification is
  'PER-04: motivo da alteração do texto (obrigatório para Cacho e Vinho; administração altera livremente).';

notify pgrst, 'reload schema';
commit;
