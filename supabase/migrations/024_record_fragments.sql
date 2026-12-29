-- 024_record_fragments.sql — ordem e papel do fragmento dentro do registro.
--
-- regions já é o fragmento físico (record_id + capture_id + polygon).
-- Estas colunas guardam a posição do fragmento DENTRO do registro lógico:
-- fragment_order é a ordem documental explícita (independente da ordem de
-- criação ou da página); fragment_role é auxiliar de navegação
-- ('start' | 'continuation' | 'end').

alter table public.regions
  add column if not exists fragment_order smallint,
  add column if not exists fragment_role text;
