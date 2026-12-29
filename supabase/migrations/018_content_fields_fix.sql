-- 018_content_fields_fix.sql — ajustes nos campos comuns do assento.
--
-- 1. record_number removido: o identificador do assento é o próprio
--    record_id (FK para records) — "number" parecia numeração de página.
-- 2. diocese removida: o local do ato é parish/parish_id (places) —
--    diocese é jurisdição religiosa, não o lugar literal.

alter table public.record_content drop column if exists record_number;
alter table public.record_content drop column if exists diocese;
