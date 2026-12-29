-- Identidade das freguesias: heráldica (Heráldica Cívica) e referência da Wikipédia.
-- Imagens não são copiadas: guardamos o endereço de origem e o crédito.
-- A ordenação heráldica (texto do brasão/bandeira) é ato oficial publicado em Diário da República.
begin;

create table if not exists public.place_heraldry (
  place_id uuid primary key references public.places(id) on delete cascade,
  source text not null default 'heraldica_civica' check (source in ('heraldica_civica', 'manual')),
  source_url text not null check (source_url ~ '^https://'),
  source_name text not null default '',
  orago text not null default '',
  seat text not null default '',
  area_km2 numeric(10, 2),
  arms_image_url text check (arms_image_url is null or arms_image_url ~ '^https://'),
  arms_blazon text not null default '' check (length(arms_blazon) <= 4000),
  flag_image_url text check (flag_image_url is null or flag_image_url ~ '^https://'),
  flag_blazon text not null default '' check (length(flag_blazon) <= 2000),
  opinion_date date,
  assembly_date date,
  publication text not null default '',
  publication_date date,
  dgal_registry text not null default '',
  creation_act text not null default '',
  merged_from text[] not null default '{}',
  has_official_arms boolean not null default false,
  imported_by uuid,
  retrieved_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.place_heraldry is
  'Brasão e bandeira da freguesia com a ordenação heráldica oficial. Imagens referenciadas na origem, com crédito.';

create table if not exists public.place_references (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  kind text not null check (kind in ('wikipedia')),
  url text not null check (url ~ '^https://'),
  title text not null,
  extract text not null default '' check (length(extract) <= 6000),
  revision_id bigint,
  language text not null default 'pt',
  license text not null default 'CC BY-SA 4.0',
  imported_by uuid,
  retrieved_at timestamptz not null default now(),
  unique (place_id, kind)
);
comment on table public.place_references is
  'Resumo de referência (Wikipédia), com revisão, licença e link para atribuição.';

alter table public.place_heraldry enable row level security;
alter table public.place_references enable row level security;
revoke all on public.place_heraldry, public.place_references from public, anon, authenticated;
grant select, insert, update, delete on public.place_heraldry, public.place_references to service_role;

notify pgrst, 'reload schema';
commit;
