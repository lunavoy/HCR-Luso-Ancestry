-- 011_regions_ontology.sql — Ontologia região → sub-região → linha → palavra.
--
-- zones passa a se chamar regions. Uma região pode ser de topo
-- (page_number, prefatory_note, selo, ou o próprio registro) ou sub-região
-- (parent_id preenchido: parágrafo principal, cabeçalho, margem, assinatura
-- dentro de uma região de registro). region_type é texto livre — a etiqueta
-- define o que a região é (ex.: baptism_record_1, page_number).
-- regions.record_id liga a região de registro à entidade semântica records.
-- regions.continues_region_id liga partes de uma mesma região entre páginas.

begin;

-- ============================================================
-- 1. Renomeações
-- ============================================================

alter table public.zones rename to regions;
alter table public.zone_types rename to region_types;

alter table public.regions rename column zone_type to region_type;
alter table public.lines rename column zone_id to region_id;
alter table public.faces rename column written_number_zone_id to written_number_region_id;

-- ============================================================
-- 2. Hierarquia e vínculos
-- ============================================================

alter table public.regions
  add column parent_id uuid references public.regions(id) on delete cascade,
  add column continues_region_id uuid references public.regions(id) on delete set null,
  add column record_id uuid references public.records(id) on delete set null;

create index if not exists regions_parent_idx on public.regions(parent_id);
create index if not exists regions_record_idx on public.regions(record_id);
create index if not exists regions_continues_idx on public.regions(continues_region_id);

-- ============================================================
-- 3. Funções, gatilhos e view que referenciam os nomes antigos
-- ============================================================

-- Gatilho: linha só entra em região cujo tipo não proíbe texto.
create or replace function public.lines_require_text_region() returns trigger
language plpgsql set search_path = '' as $$
declare
  has_text boolean;
begin
  select rt.has_text into has_text
  from public.lines l
  join public.regions r on r.id = l.region_id
  left join public.region_types rt on rt.code = r.region_type
  where l.id = new.id;
  if has_text is false then
    raise exception 'Linha não pode pertencer a região sem texto (%)', new.region_id;
  end if;
  return new;
end
$$;

drop trigger if exists lines_require_text_zone on public.lines;
drop function if exists public.lines_require_text_zone();
drop trigger if exists lines_require_text_region on public.lines;
create trigger lines_require_text_region before insert or update on public.lines
for each row execute function public.lines_require_text_region();

-- Gatilho de geometria original imutável (nome cosmético atualizado).
create or replace function public.regions_original_geometry_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.original_polygon is distinct from old.original_polygon then
    raise exception 'original_polygon é imutável';
  end if;
  return new;
end
$$;

drop trigger if exists zones_original_immutable on public.regions;
drop function if exists public.zones_original_geometry_immutable();
drop trigger if exists regions_original_immutable on public.regions;
create trigger regions_original_immutable before update on public.regions
for each row execute function public.regions_original_geometry_immutable();

-- View de treino: nomes de colunas novos.
-- (CREATE OR REPLACE não renomeia coluna de view — drop + create.)
drop view if exists public.v_training_lines;
create view public.v_training_lines as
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
  r.region_type,
  l.line_type,
  l.is_verified
from public.lines l
join public.line_transcriptions t on t.line_id = l.id and t.is_current
join public.regions r on r.id = l.region_id
join public.face_captures fc on fc.id = r.capture_id
join public.images i on i.id = fc.image_id
where t.is_verified;

-- Gatilho updated_at: renomeia a entrada cosmética.
do $$
declare
  t text;
begin
  foreach t in array array['regions','lines','words'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format(
      'create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()',
      t, t);
  end loop;
end $$;

-- Vocabulário sugerido de regiões (o tipo em si é texto livre).
insert into public.region_types
  (code, label_pt, has_text, transcribe, relation, phase, active, escriptorium_name) values
  ('page_number', 'Número da página', true, true, 'identifica a folha', 1, true, null),
  ('prefatory_note', 'Nota prefacial / termo de abertura', true, true, 'descreve o documento', 1, true, null),
  ('seal', 'Selo', false, false, 'nenhuma', 1, true, null),
  ('stamp', 'Carimbo', false, false, 'nenhuma', 1, true, null),
  ('record', 'Registro', true, true, 'contém sub-regiões de um evento', 1, true, null),
  ('main_text', 'Parágrafo principal', true, true, 'sub-região do registro', 1, true, null),
  ('header', 'Cabeçalho do registro', true, true, 'sub-região do registro', 1, true, null),
  ('footer', 'Rodapé do registro', true, true, 'sub-região do registro', 1, true, null),
  ('margin_note', 'Anotação lateral', true, true, 'sub-região do registro', 1, true, null),
  ('signature', 'Assinatura', true, false, 'sub-região do registro', 1, true, null),
  ('unclassified', 'Não classificada', null, null, 'provisório', 1, true, null)
on conflict (code) do nothing;

commit;
