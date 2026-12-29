-- 003_ontology_fixes.sql — Correções pós-implatação da ontologia.
--
begin;

-- O gatilho original_geometry_immutable referencia original_baseline,
-- coluna que zones não possui. Versão específica para zones.
create or replace function public.zones_original_geometry_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.original_polygon is distinct from old.original_polygon then
    raise exception 'original_polygon é imutável';
  end if;
  return new;
end
$$;

drop trigger if exists zones_original_immutable on public.zones;
create trigger zones_original_immutable before update on public.zones
for each row execute function public.zones_original_geometry_immutable();

-- View de treino: linhas cuja transcrição corrente foi verificada.
-- Mantém os nomes usados por src/recognition/htr/training/export_supabase.py.
create or replace view public.v_training_lines as
select
  l.id,
  fc.image_id as page_id,
  i.storage_bucket,
  i.storage_path,
  i.original_filename,
  i.document_id,
  l.polygon,
  l.baseline,
  t.text as corrected_text,
  t.confidence,
  t.model_name,
  t.source as transcription_source,
  z.zone_type,
  l.line_type,
  l.is_verified
from public.lines l
join public.line_transcriptions t on t.line_id = l.id and t.is_current
join public.zones z on z.id = l.zone_id
join public.face_captures fc on fc.id = z.capture_id
join public.images i on i.id = fc.image_id
where t.is_verified;

commit;
