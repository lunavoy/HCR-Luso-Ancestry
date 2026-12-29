-- 028_archival_sources.sql — Proveniência arquivística de documentos e imagens.
--
-- Modelo entidade-relacionamento por segmento do código de referência
-- DIGITARQ / ISAD(G) (ex.: PT-ADVRL-PRQ-PVLP25-001-045_m0001.jpg):
--
--   país        → archives.country_code            ('PT', ISO)
--   arquivo     → archives.code                    ('ADVRL')
--   grupo       → archival_funds.group_code        ('PRQ')
--   fundo       → archival_funds.code              ('PVLP25' = paróquia)
--   série       → archival_series.code             ('001' = batismos)
--   unidade     → documents.unit_code              ('045' = livro)
--   imagem      → images.external_filename/frame   ('m0001')
--
-- Decisão de modelação (docs/architecture/importacao-diretriz.md):
-- `documents` continua a representar o livro e `images` a página — não se
-- duplicam tabelas. As novas tabelas guardam apenas a proveniência externa;
-- `archival_funds.place_id` liga o fundo (paróquia) à tabela `places`
-- (IMP-01.02), e `archival_series.record_type` classifica o tipo de livro
-- ('baptism' | 'marriage' | 'death' | outro), reutilizando o vocabulário de
-- `documents.metadata->>'record_type'`.
--
-- País e grupo de fundos são colunas (não tabelas): o país é um código ISO
-- único e o grupo ('PRQ', 'NOT', 'TRI'…) é um prefixo estável por arquivo.

begin;

-- Entidade custodiadora (arquivo distrital, arquivo nacional, etc.).
create table if not exists public.archives (
  id uuid primary key default gen_random_uuid(),
  country_code text not null default 'PT',
  code text not null unique,               -- 'ADVRL', 'ADPRT', 'ADBRG', 'ANTT'…
  name text not null,                      -- 'Arquivo Distrital de Vila Real'
  portal_url text,                         -- 'https://digitarq.arquivos.pt'
  oai_base_url text,                       -- 'https://digitarq.arquivos.pt/oai'
  oai_set_spec text,                       -- partição OAI-PMH ('ADVRL')
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Fundo de arquivo = unidade de descrição de topo (paróquia, coleção, fundo).
-- 'PVLP25' → Paróquia de Sonim; a ligação à freguesia é via place_id.
create table if not exists public.archival_funds (
  id uuid primary key default gen_random_uuid(),
  archive_id uuid not null references public.archives(id) on delete cascade,
  group_code text not null,                -- 'PRQ' registos paroquiais, 'NOT' notarial…
  code text not null,                      -- 'PVLP25'
  title text,                              -- 'Paróquia de Sonim'
  place_id uuid references public.places(id) on delete set null,
  parent_id uuid references public.archival_funds(id) on delete set null,
  external_id text,                        -- docId DIGITARQ ('f313eeeb…')
  source_url text,                         -- 'https://digitarq.arquivos.pt/documentDetails/<id>'
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (archive_id, group_code, code)
);

create index if not exists archival_funds_place_idx on public.archival_funds (place_id);
create index if not exists archival_funds_archive_idx on public.archival_funds (archive_id);

-- Série documental = tipo de livro dentro do fundo.
-- '001' batismos, '002' casamentos, '003' óbitos (verificado em PVLP20/PVLP25);
-- outras séries (004 testamentos, 005 capítulos, 007 receita, 014 licenças…)
-- ficam com record_type livre até curadoria.
create table if not exists public.archival_series (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.archival_funds(id) on delete cascade,
  code text not null,                      -- '001', '002', '078A'…
  title text,                              -- 'Registo de baptismos'
  record_type text,                        -- 'baptism' | 'marriage' | 'death' | …
  description_level text,                  -- nível EAD ('SR' série)
  external_id text,                        -- docId DIGITARQ da série
  source_url text,
  date_initial date,
  date_final date,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (fund_id, code)
);

create index if not exists archival_series_fund_idx on public.archival_series (fund_id);
create index if not exists archival_series_record_type_idx on public.archival_series (record_type);

-- O livro/unidade de instalação continua a ser `documents`; acrescenta-se a
-- proveniência: série a que pertence, código da unidade e identidade externa.
alter table public.documents
  add column if not exists archival_series_id uuid
    references public.archival_series(id) on delete set null,
  add column if not exists unit_code text,          -- '045', '078A'…
  add column if not exists external_id text,        -- docId DIGITARQ do livro
  add column if not exists provider text;           -- 'digitarq' | 'upload' | …

create index if not exists documents_archival_series_idx
  on public.documents (archival_series_id);
create index if not exists documents_external_id_idx
  on public.documents (external_id);

-- A página/imagem continua a ser `images`; acrescenta-se a referência externa
-- estável e as URLs de visualização remota (nunca os bytes).
alter table public.images
  add column if not exists provider text,           -- 'digitarq' | 'upload' | …
  add column if not exists external_page_id text,   -- fileId DIGITARQ
  add column if not exists external_filename text,  -- 'PT-ADVRL-PRQ-PVLP25-001-045_m0001.jpg'
  add column if not exists frame_label text,        -- 'm0001' — ordem de captura
  add column if not exists source_url text,         -- URL canónica da imagem (dissemination)
  add column if not exists thumbnail_url text;      -- URL da miniatura

create index if not exists images_external_page_idx on public.images (external_page_id);
create index if not exists images_provider_idx on public.images (provider);

-- RLS ativo; acesso somente via FastAPI com chave secreta (mesmo padrão de 002).
alter table public.archives enable row level security;
alter table public.archival_funds enable row level security;
alter table public.archival_series enable row level security;

-- Seed mínimo: Arquivo Distrital de Vila Real + fundos do acervo piloto
-- (Santa Valha PVLP20 e Sonim PVLP25, concelho de Valpaços). place_id fica
-- NULL até a freguesia existir em `places` (ver IMP-01.02 / seed-places).
insert into public.archives (country_code, code, name, portal_url, oai_base_url, oai_set_spec)
values ('PT', 'ADVRL', 'Arquivo Distrital de Vila Real',
        'https://digitarq.arquivos.pt',
        'https://digitarq.arquivos.pt/oai', 'ADVRL')
on conflict (code) do nothing;

insert into public.archival_funds (archive_id, group_code, code, title, external_id, source_url)
select a.id, 'PRQ', f.code, f.title, f.external_id,
       'https://digitarq.arquivos.pt/documentDetails/' || f.external_id
from public.archives a,
     (values
       ('PVLP20', 'Paróquia de Santa Valha', 'a78533631d3d449594e9845a4b16cb1c'),
       ('PVLP25', 'Paróquia de Sonim',        'f313eeebfe4a46d5a85d7120aa7e1527')
     ) as f(code, title, external_id)
where a.code = 'ADVRL'
on conflict (archive_id, group_code, code) do nothing;

insert into public.archival_series (fund_id, code, title, record_type, description_level,
                                    external_id, source_url, date_initial, date_final)
select fd.id, s.code, s.title, s.record_type, 'SR', s.external_id,
       'https://digitarq.arquivos.pt/documentDetails/' || s.external_id,
       s.date_initial, s.date_final
from public.archival_funds fd
join public.archives a on a.id = fd.archive_id and a.code = 'ADVRL'
join (values
       -- PVLP25 (Sonim): séries verificadas via /api/docs/details do fundo
       ('PVLP25', '001', 'Registo de baptismos',   'baptism', '525e53ed4a974dcc907c36f4fb9a0813', null::date, null::date),
       ('PVLP25', '002', 'Registo de casamentos',  'marriage','1452976aa4634dc98f069f660de5072c', null::date, null::date),
       ('PVLP25', '003', 'Registo de óbitos',      'death',   '0b8cdc51ff164c4da8c28d531aa6f185', null::date, null::date),
       ('PVLP25', '004', 'Registo de testamentos', null,      '197b105071db4473ade016e26bb30457', null::date, null::date),
       ('PVLP25', '005', 'Registo de capítulos e visitações', null, '33620f7232674b759bb9d849c1201afc', null::date, null::date),
       ('PVLP25', '007', 'Receita e despesa',      null,      '2345f22dd34c4ad7a2ac2121a942d8e1', null::date, null::date),
       ('PVLP25', '014', 'Registo de licenças de casamento', null, 'f1f947cd06274ae388d9a30d36d53ebe', null::date, null::date),
       -- PVLP20 (Santa Valha): série de batismos verificada
       ('PVLP20', '001', 'Registo de baptismos',   'baptism', '12166ed5d7a8403dbeca0df48f89e993', null::date, null::date)
     ) as s(fund_code, code, title, record_type, external_id, date_initial, date_final)
  on fd.archive_id = a.id and fd.group_code = 'PRQ' and fd.code = s.fund_code
on conflict (fund_id, code) do nothing;

-- updated_at automático, mesmo padrão das restantes tabelas (migração 002).
do $$
declare t text;
begin
  foreach t in array array['archives','archival_funds','archival_series'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format(
      'create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()',
      t, t);
  end loop;
end $$;

commit;
