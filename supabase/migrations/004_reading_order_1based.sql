-- reading_order/seq passam a ser base 1 (Linha 1, Palavra 1, ...).
-- Palavras: afasta todos os seq do range válido e renumera por linha
-- (seq é unique por linha e a constraint não é deferrable).
update public.words set seq = seq + 1000000;
with ranked as (
  select id, row_number() over (partition by line_id order by seq, id) as rn
  from public.words
)
update public.words w set seq = r.rn from ranked r where w.id = r.id;

-- Linhas e zonas: deslocamento uniforme preserva a ordem relativa.
update public.lines set reading_order = reading_order + 1;
update public.zones set reading_order = reading_order + 1;
