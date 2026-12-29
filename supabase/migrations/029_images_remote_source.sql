-- 029: imagens de fonte remota (DIGITARQ/URL) não têm objeto no Storage.
-- storage_path era NOT NULL (herdado de pages); passa a aceitar NULL.
alter table public.images
  alter column storage_path drop not null;

comment on column public.images.storage_path is
  'Path no Supabase Storage; NULL quando a imagem é remota (source_url).';
