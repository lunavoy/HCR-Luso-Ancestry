-- Aplicação manual no SQL Editor. Não infere frente/verso ou reclassifica dados.
begin;
alter table public.images add column if not exists physical_metadata jsonb
  not null default '{}'::jsonb check (jsonb_typeof(physical_metadata) = 'object');
alter table public.words add column if not exists entity_type text
  check (entity_type is null or entity_type in
    ('person_name', 'place_name', 'address', 'date', 'occupation', 'relationship', 'organization', 'other'));
comment on column public.images.physical_metadata is
  'Observações da imagem e do suporte: lados confirmados, conservação, margens; não determina conteúdo documental.';
comment on column public.words.entity_type is
  'Interpretação da palavra; independente de token_kind, geometria, transcrição e legibilidade.';
insert into public.region_types (code, label_pt, has_text, transcribe, relation, phase, active) values
  ('damage', 'Dano no suporte', false, false, 'observação física', 1, true),
  ('stain', 'Mancha', false, false, 'observação física', 1, true),
  ('erasure', 'Rasura', false, false, 'observação física', 1, true),
  ('tear', 'Rasgo', false, false, 'observação física', 1, true),
  ('hole', 'Furo ou perda de suporte', false, false, 'observação física', 1, true),
  ('margin', 'Margem', false, false, 'observação física', 1, true),
  ('gutter', 'Dobra ou união do livro', false, false, 'observação física', 1, true),
  ('page_surface', 'Área da página', false, false, 'observação física', 1, true),
  ('bleed_through', 'Escrita visível do outro lado', false, false, 'observação física', 1, true),
  ('digitization_artifact', 'Marca da digitalização', false, false, 'observação da imagem', 1, true),
  ('ruling', 'Pautado ou linhas-guia', false, false, 'observação física', 1, true)
on conflict (code) do nothing;
commit;
