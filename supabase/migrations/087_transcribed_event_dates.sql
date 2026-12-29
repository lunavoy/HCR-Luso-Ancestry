-- Correções já aplicadas via API. Reproduzíveis pelo identificador da fonte.
-- "supra" e "dito" remetem ao mês/ano do batismo no mesmo registro.
with reviewed(record_id,kind,original,dt,tm) as (values
  ('40c9ce39-f5d2-4162-8007-4baa46b989ef', 'baptism', 'dezenove dias do mez de janeiro do anno de mil novecentos e tres,', '1903-01-19', null),
  ('151d289b-d8ed-410a-a3dd-da671f04c8fb', 'baptism', 'vinte e quatro dias do mez de fevereiro do anno de mil novecentos e tres,', '1903-02-24', null),
  ('40c9ce39-f5d2-4162-8007-4baa46b989ef', 'birth', 'seis horas da tarde do dia onze do mez e anno supra,', '1903-01-11', '18:00:00'),
  ('151d289b-d8ed-410a-a3dd-da671f04c8fb', 'birth', 'seis horas da manhã doa dia onze de janeiro do anno supra,', '1903-01-11', '06:00:00'),
  ('d2aaa7b6-eccd-4bf8-9fb8-3290d5c79396', 'birth', 'nasceu nesta freguezia ás sete horas do dia onze do dito mez e anno', '1889-04-11', '07:00:00')
)
update public.events e
set event_date=r.dt::date, date_precision='day', event_time=coalesce(e.event_time,r.tm::time)
from reviewed r join public.event_sources s on s.source_record_id=r.record_id::uuid
where e.event_id=s.event_id and e.event_type_id=r.kind
and e.date_text=r.original and e.event_date is null;
