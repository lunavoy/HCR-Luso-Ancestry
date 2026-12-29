begin;

alter table public.persons
  add column if not exists sex text check (sex in ('masculino', 'feminino')),
  add column if not exists married_name text,
  add column if not exists alternative_names text[] not null default '{}',
  add column if not exists familysearch_id text check (familysearch_id ~ '^[A-Z0-9]{4}-[A-Z0-9]{3}$'),
  add column if not exists death_place text,
  add column if not exists other_events jsonb not null default '[]'::jsonb
    check (jsonb_typeof(other_events) = 'array'),
  add column if not exists vital_source_ids uuid[] not null default '{}';

create unique index if not exists persons_familysearch_id_uidx
  on public.persons (familysearch_id) where familysearch_id is not null;

notify pgrst, 'reload schema';
commit;
