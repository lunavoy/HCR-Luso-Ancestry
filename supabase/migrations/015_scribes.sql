-- 015_scribes.sql — escribas/párocos que redigiram os livros.
--
-- Os registros paroquiais são assinados pelo celebrante; cada livro tem
-- tipicamente um único escriba por período. A tabela `scribes` registra a
-- pessoa e a época em que escreveu (active_from/active_to), permitindo:
--   - atribuir cada documento ao seu escriba (documents.scribe_id);
--   - observar transições de pároco ao longo do tempo;
--   - dividir os dados de treino IA por escriba (proxy de "mão"), evitando
--     que o mesmo punho apareça em treino e validação.

create table if not exists public.scribes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  aliases text[] not null default '{}',
  notes text,
  active_from date,
  active_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists scribes_name_idx on public.scribes (name);

alter table public.documents
  add column if not exists scribe_id uuid references public.scribes(id) on delete set null;

create index if not exists documents_scribe_idx on public.documents (scribe_id);
