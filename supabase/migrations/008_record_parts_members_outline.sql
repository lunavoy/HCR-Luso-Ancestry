-- Registro: contorno desenhado + membros explícitos por parte.
-- Antes, record_parts guardava só start/end_line_id e o polígono do registro
-- era recalculado como bbox das linhas das pontas — o que "encolhia" o
-- registro para o parágrafo principal e ignorava anotações laterais.
alter table record_parts
    add column if not exists member_line_ids uuid[],
    add column if not exists outline jsonb;

comment on column record_parts.member_line_ids is
    'IDs de todas as linhas membro da parte (start/end são só os limites do intervalo).';
comment on column record_parts.outline is
    'Polígono desenhado pelo usuário nesta página; null = derivar das linhas.';
