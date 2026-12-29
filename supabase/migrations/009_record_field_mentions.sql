-- Menções de campo sobre a transcrição de um registro (etapa de validação).
-- Cada linha liga um trecho literal da transcrição (linha + offsets de
-- caracteres) a um campo de baptism_record_content. É o par de treino da
-- IA de sintaxe: "neste contexto, este trecho é o nome do batizado".
-- group_key agrupa os segmentos de uma mesma menção que ocupa várias linhas.

create table if not exists public.record_field_mentions (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.records(id) on delete cascade,
  group_key text not null,
  field_name text not null,
  line_id uuid references public.lines(id) on delete cascade,
  token_start integer,
  token_end integer,
  char_start integer,
  char_end integer,
  text text not null,
  seq integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists record_field_mentions_record_idx
  on public.record_field_mentions (record_id);

alter table public.record_field_mentions enable row level security;

commit;
