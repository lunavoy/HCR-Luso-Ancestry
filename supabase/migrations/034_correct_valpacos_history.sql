-- ORG-01: corrige os vínculos de 1850 após conferência da história de Valpaços.
-- A migration 033 já foi aplicada; esta migration substitui apenas os dois
-- registros semeados a partir da indicação preliminar do levantamento.
-- Fonte: https://clubehistoriaesvalp.blogspot.com/2012/05/as-freguesias-do-actual-concelho-de.html
begin;

-- Monforte do Rio Livre é uma unidade histórica distinta do atual concelho de
-- Monforte. O estudo informa que o concelho foi extinto no decreto de
-- 31-12-1853; o seu início não é fixado por esta fonte.
insert into public.places (name, kind, valid_to, notes, administrative_status)
select 'Monforte do Rio Livre', 'concelho', date '1853-12-31',
       'Concelho histórico; extinção pelo decreto de 31-12-1853. Fonte: Clube de História de Valpaços (Leonel Salvado), “As freguesias do actual concelho de Valpaços nos meados do século XVIII”, secção 1.1.',
       'extinct'
where not exists (
  select 1 from public.places
  where name = 'Monforte do Rio Livre' and kind = 'concelho'
);

update public.places
set valid_to = date '1853-12-31',
    administrative_status = 'extinct',
    notes = case
      when position('Clube de História de Valpaços' in coalesce(notes, '')) > 0 then notes
      else concat_ws(E'\n', notes,
        'Concelho histórico extinto pelo decreto de 31-12-1853. Fonte: Clube de História de Valpaços (Leonel Salvado), secção 1.1.')
    end,
    updated_at = now()
where name = 'Monforte do Rio Livre' and kind = 'concelho';

-- Remove exclusivamente os dois vínculos de 1850 introduzidos pela migration
-- 033 com base na informação preliminar: Tinhela→Valpaços e Valpaços→Bragança.
delete from public.place_relationships r
using public.places subject, public.places target
where r.subject_place_id = subject.id
  and r.target_place_id = target.id
  and r.relationship_type = 'administrative_parent'
  and r.valid_from_year = 1850
  and r.valid_to_year = 1850
  and r.source_reference = 'Indicação histórica fornecida no levantamento ORG-01'
  and (
    (subject.kind = 'freguesia' and subject.name = 'Tinhela'
      and subject.freguesia_code = '171235'
      and target.kind = 'concelho_atual' and target.name = 'Valpaços')
    or
    (subject.kind = 'concelho_atual' and subject.name = 'Valpaços'
      and target.kind = 'distrito_atual' and target.name = 'Bragança')
  );

-- Em 1850, a freguesia de Tinhela ainda integrava o concelho de Monforte do
-- Rio Livre. A transferência para Valpaços foi decretada em 31-12-1853.
-- O modelo atual seleciona anos inteiros: 1850 é guardado como fotografia e
-- 1854 como primeiro ano civil completo após o decreto. A data legal exata fica
-- nas notas; não se afirma que a mudança ocorreu em 01-01-1854.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1850, 1850,
       'Leonel Salvado, Clube de História de Valpaços, secção 1.1 (2012)',
       'Fotografia administrativa de 1850: Tinhela pertencia a Monforte do Rio Livre. A fonte informa que Tinhela passou de Monforte para Valpaços por decreto de 31-12-1853; a data exata da transferência não cabe na resolução anual deste vínculo.'
from public.places subject
join public.places target on target.name = 'Monforte do Rio Livre'
  and target.kind = 'concelho'
where subject.name = 'Tinhela' and subject.kind = 'freguesia'
  and subject.freguesia_code = '171235'
on conflict do nothing;

-- O mapa citado pelo estudo cobre 1840–1860 no distrito atual de Vila Real.
-- Registamos as fotografias de 1850 para permitir a navegação desse ano, sem
-- converter o intervalo do mapa em datas legais de vigência.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1850, 1850,
       'Leonel Salvado, Clube de História de Valpaços, secção 1.1 (2012)',
       'Fotografia de 1850 no contexto do mapa de divisões administrativas de 1840–1860 referido no estudo; não representa, por si só, a data legal de criação ou alteração do distrito.'
from public.places subject
join public.places target on target.name = 'Vila Real'
  and target.kind = 'distrito_atual'
where (subject.name = 'Valpaços' and subject.kind = 'concelho_atual')
   or (subject.name = 'Monforte do Rio Livre' and subject.kind = 'concelho')
on conflict do nothing;

-- Primeira fotografia anual completa após o decreto de 31-12-1853.
insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1854, 1854,
       'Decreto de 31-12-1853, conforme Leonel Salvado, Clube de História de Valpaços, secção 1.1 (2012)',
       'Primeiro ano civil completo após a transferência de Tinhela do concelho de Monforte do Rio Livre para o concelho de Valpaços. A data do ato é 31-12-1853; esta fotografia anual não altera essa data.'
from public.places subject
join public.places target on target.name = 'Valpaços'
  and target.kind = 'concelho_atual'
where subject.name = 'Tinhela' and subject.kind = 'freguesia'
  and subject.freguesia_code = '171235'
on conflict do nothing;

insert into public.place_relationships
  (subject_place_id, target_place_id, relationship_type, valid_from_year,
   valid_to_year, source_reference, notes)
select subject.id, target.id, 'administrative_parent', 1854, 1854,
       'Leonel Salvado, Clube de História de Valpaços, secção 1.1 (2012)',
       'Fotografia de 1854 após a transferência de Tinhela para Valpaços; o distrito contextualizado pelo estudo é o atual distrito de Vila Real.'
from public.places subject
join public.places target on target.name = 'Vila Real'
  and target.kind = 'distrito_atual'
where subject.name = 'Valpaços' and subject.kind = 'concelho_atual'
on conflict do nothing;

commit;
