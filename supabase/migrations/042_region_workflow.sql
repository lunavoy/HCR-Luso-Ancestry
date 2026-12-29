-- Marcos editoriais de regiões, separados da validação de texto e dados.
create table if not exists public.page_region_checkpoints (
  page_id uuid not null references public.images(id) on delete cascade,
  phase smallint not null check (phase in (1, 2)),
  annotation_signature jsonb not null check (jsonb_typeof(annotation_signature) = 'object'),
  event_facts jsonb not null default '{}'::jsonb check (jsonb_typeof(event_facts) = 'object'),
  confirmed_by uuid references auth.users(id) on delete set null,
  confirmed_at timestamptz not null default now(),
  primary key (page_id, phase)
);
create index if not exists page_region_checkpoints_user_idx on public.page_region_checkpoints(confirmed_by);
alter table public.page_region_checkpoints enable row level security;
revoke all on public.page_region_checkpoints from public, anon, authenticated;
grant select, insert, update on public.page_region_checkpoints to service_role;
comment on table public.page_region_checkpoints is 'Revisão humana das regiões; não equivale a transcrição ou dados validados. A API verifica assinaturas e o livro inteiro antes da fase 2.';
