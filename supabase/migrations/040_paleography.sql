-- Sprint 01: extensão aditiva da estrutura images → captures → regions → lines → words.
-- Aplicar manualmente no SQL Editor. Nenhuma tabela/linha existente é reescrita.
begin;

create table public.glyphs (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.images(id) on delete restrict,
  line_id uuid references public.lines(id) on delete set null,
  word_id uuid references public.words(id) on delete set null,
  source_sha256 text not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  image_width integer not null check (image_width > 0),
  image_height integer not null check (image_height > 0),
  source_snapshot jsonb not null,
  revision integer not null default 1 check (revision > 0),
  status text not null default 'draft' check (status in ('draft', 'validated')),
  created_by uuid not null,
  updated_by uuid not null,
  validated_by uuid,
  validated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
-- Identificadores dos pesquisadores são preservados mesmo se a conta for removida.
create index glyphs_page_idx on public.glyphs(page_id, created_at, id);
create index glyphs_line_idx on public.glyphs(line_id, created_at, id);
create index glyphs_word_idx on public.glyphs(word_id);

create table public.glyph_annotations (
  glyph_id uuid primary key references public.glyphs(id) on delete restrict,
  kind text not null check (kind in ('rectangle', 'polygon')),
  points jsonb not null check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) >= 3),
  strokes jsonb not null default '[]'::jsonb check (jsonb_typeof(strokes) = 'array'),
  coordinate_space text not null default 'page_normalized' check (coordinate_space = 'page_normalized')
);
comment on column public.glyph_annotations.strokes is
  'Anotação vetorial auxiliar do pesquisador; nunca substitui pixels ou tinta do documento.';

create table public.paleographic_labels (
  glyph_id uuid primary key references public.glyphs(id) on delete restrict,
  character text not null default '',
  unicode jsonb not null default '[]'::jsonb,
  reading text not null check (reading in ('identified', 'uncertain', 'unknown')),
  category text not null check (category in ('letter', 'diacritic', 'abbreviation', 'ligature', 'symbol', 'unknown')),
  variant text not null default '',
  position text not null check (position in ('initial', 'medial', 'final', 'isolated', 'unknown')),
  legibility text not null check (legibility in ('good', 'partial', 'illegible', 'unknown')),
  notes text not null default '',
  check (reading <> 'identified' or length(character) > 0),
  check (reading <> 'unknown' or character = '')
);

create table public.glyph_images (
  id uuid primary key default gen_random_uuid(),
  glyph_id uuid not null references public.glyphs(id) on delete restrict,
  annotation_revision integer not null,
  kind text not null check (kind in ('original', 'grayscale', 'contrast', 'binarized', 'mask')),
  storage_bucket text not null default 'paleography' check (storage_bucket = 'paleography'),
  storage_path text not null unique,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  pixel_bounds jsonb not null,
  is_current boolean not null default true,
  created_at timestamptz not null default now()
);
create index glyph_images_glyph_idx on public.glyph_images(glyph_id);
create unique index glyph_images_current_idx on public.glyph_images(glyph_id, kind) where is_current;

create table public.glyph_revision_history (
  id bigint generated always as identity primary key,
  glyph_id uuid not null references public.glyphs(id) on delete restrict,
  revision integer not null,
  operation text not null check (operation in ('create', 'update', 'process', 'validate', 'delete')),
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  snapshot jsonb not null,
  unique(glyph_id, revision)
);

-- API FastAPI autenticada é o único ponto de acesso, como nas demais tabelas de revisão.
alter table public.glyphs enable row level security;
alter table public.glyph_annotations enable row level security;
alter table public.paleographic_labels enable row level security;
alter table public.glyph_images enable row level security;
alter table public.glyph_revision_history enable row level security;
revoke all on public.glyphs, public.glyph_annotations, public.paleographic_labels,
  public.glyph_images, public.glyph_revision_history from public, anon, authenticated, service_role;
grant select, insert, update on public.glyphs, public.glyph_annotations, public.paleographic_labels,
  public.glyph_images to service_role;
grant select, insert on public.glyph_revision_history to service_role;
grant usage, select on sequence public.glyph_revision_history_id_seq to service_role;

insert into storage.buckets(id, name, public, allowed_mime_types)
values ('paleography', 'paleography', false, array['image/png'])
on conflict (id) do nothing;

-- Uma revisão altera geometria, rótulo, imagens e histórico na mesma transação.
-- SECURITY INVOKER: acesso limitado à service_role; nunca chamável por clientes públicos.
create function public.save_paleographic_annotation(
  p_operation text, p_payload jsonb, p_actor uuid, p_expected_revision integer default null
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid := (p_payload->>'id')::uuid;
  v_g public.glyphs;
  v_image jsonb;
  v_geometry jsonb;
  v_label jsonb;
begin
  if p_actor is null then raise exception 'Pesquisador obrigatório'; end if;
  if p_operation = 'create' then
    -- Reconfirma o vínculo físico dentro da transação, após as verificações da API.
    if not exists (
      select 1 from public.lines ln
      join public.regions r on r.id = ln.region_id
      join public.face_captures c on c.id = r.capture_id
      join public.images i on i.id = c.image_id
      where ln.id = (p_payload->>'line_id')::uuid
        and i.id = (p_payload->>'page_id')::uuid
        and i.sha256 = p_payload->>'source_sha256'
        and ln.polygon = p_payload->'source_snapshot'->'line_polygon'
    ) then
      raise exception 'Origem alterada durante a criação' using errcode = '40001';
    end if;
    insert into public.glyphs(id, page_id, line_id, word_id, source_sha256,
      image_width, image_height, source_snapshot, created_by, updated_by)
    values(v_id, (p_payload->>'page_id')::uuid, (p_payload->>'line_id')::uuid,
      (p_payload->>'word_id')::uuid, p_payload->>'source_sha256',
      (p_payload->>'image_width')::integer, (p_payload->>'image_height')::integer,
      p_payload->'source_snapshot', p_actor, p_actor) returning * into v_g;
  else
    select * into v_g from public.glyphs where id = v_id and deleted_at is null for update;
    if not found or v_g.revision is distinct from p_expected_revision then
      raise exception 'Revisão desatualizada' using errcode = '40001';
    end if;
    if p_operation is null or p_operation not in ('update', 'process', 'validate', 'delete') then
      raise exception 'Operação inválida';
    end if;
    update public.glyphs set revision = revision + 1, updated_by = p_actor, updated_at = now()
      where id = v_id returning * into v_g;
  end if;

  if p_operation in ('create', 'update') then
    if p_payload->>'word_id' is not null and not exists (
      select 1 from public.words w where w.id = (p_payload->>'word_id')::uuid and w.line_id = v_g.line_id
    ) then
      raise exception 'Vínculo da palavra alterado' using errcode = '40001';
    end if;
    v_geometry := p_payload->'geometry';
    v_label := p_payload->'label';
    -- Geometria ou leitura editada sempre exige nova validação humana.
    if p_operation = 'update' then
      if exists(select 1 from public.glyph_annotations where glyph_id = v_id
        and (kind <> v_geometry->>'kind' or points <> v_geometry->'points')) then
        update public.glyph_images set is_current = false where glyph_id = v_id;
      end if;
      update public.glyphs set status = 'draft', validated_by = null, validated_at = null,
        word_id = (p_payload->>'word_id')::uuid where id = v_id;
    end if;
    insert into public.glyph_annotations(glyph_id, kind, points, strokes)
      values(v_id, v_geometry->>'kind', v_geometry->'points', v_geometry->'strokes')
      on conflict(glyph_id) do update set kind = excluded.kind, points = excluded.points, strokes = excluded.strokes;
    insert into public.paleographic_labels(glyph_id, character, unicode, reading, category, variant, position, legibility, notes)
      values(v_id, v_label->>'character', v_label->'unicode', v_label->>'reading', v_label->>'category',
        v_label->>'variant', v_label->>'position', v_label->>'legibility', v_label->>'notes')
      on conflict(glyph_id) do update set character = excluded.character, unicode = excluded.unicode,
        reading = excluded.reading, category = excluded.category, variant = excluded.variant,
        position = excluded.position, legibility = excluded.legibility, notes = excluded.notes;
  elsif p_operation = 'process' then
    update public.glyph_images set is_current = false where glyph_id = v_id;
    for v_image in select value from jsonb_array_elements(p_payload->'images') loop
      insert into public.glyph_images(glyph_id, annotation_revision, kind, storage_path, sha256, width, height, pixel_bounds)
        values(v_id, p_expected_revision, v_image->>'kind', v_image->>'storage_path', v_image->>'sha256',
          (v_image->>'width')::integer, (v_image->>'height')::integer, v_image->'pixel_bounds');
    end loop;
  elsif p_operation = 'validate' then
    if not exists (
      select 1 from public.lines ln
      join public.regions r on r.id = ln.region_id
      join public.face_captures c on c.id = r.capture_id
      join public.images i on i.id = c.image_id
      where ln.id = v_g.line_id and i.id = v_g.page_id and i.sha256 = v_g.source_sha256
        and ln.polygon = v_g.source_snapshot->'line_polygon'
    ) then
      raise exception 'Origem alterada durante a validação' using errcode = '40001';
    end if;
    if not exists(select 1 from public.glyph_images where glyph_id = v_id and is_current and kind = 'original') then
      raise exception 'Recorte original obrigatório';
    end if;
    update public.glyphs set status = 'validated', validated_by = p_actor, validated_at = now() where id = v_id;
  elsif p_operation = 'delete' then
    update public.glyphs set deleted_at = now() where id = v_id;
  end if;

  insert into public.glyph_revision_history(glyph_id, revision, operation, changed_by, snapshot)
  select v_id, v_g.revision, p_operation, p_actor, jsonb_build_object(
    'glyph', to_jsonb(g), 'geometry', to_jsonb(a), 'label', to_jsonb(l),
    'images', coalesce((select jsonb_agg(to_jsonb(i)) from public.glyph_images i
      where i.glyph_id = v_id and i.is_current), '[]'::jsonb))
  from public.glyphs g join public.glyph_annotations a on a.glyph_id = g.id
    join public.paleographic_labels l on l.glyph_id = g.id where g.id = v_id;
  return v_g.revision;
end;
$$;
revoke all on function public.save_paleographic_annotation(text, jsonb, uuid, integer) from public, anon, authenticated;
grant execute on function public.save_paleographic_annotation(text, jsonb, uuid, integer) to service_role;

comment on table public.glyphs is
  'Identidade visual; linha e palavra são associações físicas explícitas. record_id apenas no snapshot da associação documental existente.';
comment on table public.paleographic_labels is
  'Interpretação humana independente das hipóteses Kraken preservadas no source_snapshot.';
notify pgrst, 'reload schema';
commit;
