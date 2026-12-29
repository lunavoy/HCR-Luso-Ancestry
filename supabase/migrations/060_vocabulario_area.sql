-- 060 · Vocabulário «área» (docs/segmentacao-semantica.md, 04/12/2026).
-- Só rótulos e descrições de region_types: nenhum código, tabela ou coluna muda.
-- A área inteira de um batismo, casamento ou óbito é o «Registro paroquial»
-- (código record); as demais partes dele são sub-áreas.
begin;

update region_types
   set label_pt = 'Registro paroquial',
       relation = 'área inteira do registro; contém as sub-áreas'
 where code = 'record';

update region_types
   set label_pt = 'Área sem classificação'
 where code = 'unclassified';

update region_types
   set relation = replace(replace(relation, 'sub-regiões', 'sub-áreas'), 'sub-região', 'sub-área')
 where relation like '%sub-regi%';

commit;

-- Verificação:
-- select code, label_pt, relation from region_types where code in ('record','unclassified','main_text','signature');
