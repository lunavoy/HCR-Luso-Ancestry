-- Fila de tarefas de IA (segmentação Kraken e treino HTR).
-- O site (Vercel) não tem Kraken nem GPU: ele só enfileira. O worker no PC
-- da administração (scripts/ai_worker.py) pega as tarefas, executa e grava
-- o resultado. Aplicar manualmente no SQL Editor.
begin;

create table if not exists public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('segment_page', 'train')),
  page_id uuid references public.images(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  requested_by uuid,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  stage text,
  percent smallint check (percent is null or percent between 0 and 100),
  detail text not null default '' check (length(detail) <= 2000),
  params jsonb not null default '{}'::jsonb,
  result jsonb,
  error text check (length(error) <= 2000),
  worker_id text,
  heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  check (kind <> 'segment_page' or page_id is not null),
  check (kind <> 'train' or document_id is not null)
);

-- Uma página não entra duas vezes na fila enquanto a primeira não terminar.
create unique index if not exists ai_jobs_one_active_segment
  on public.ai_jobs (page_id) where kind = 'segment_page' and status in ('queued', 'running');
-- Um treino de cada vez.
create unique index if not exists ai_jobs_one_active_train
  on public.ai_jobs (kind) where kind = 'train' and status in ('queued', 'running');
create index if not exists ai_jobs_queue_idx on public.ai_jobs (status, created_at);
create index if not exists ai_jobs_page_idx on public.ai_jobs (page_id, created_at desc);
create index if not exists ai_jobs_document_idx on public.ai_jobs (document_id, created_at desc);

-- PCs que executam as tarefas: o site mostra se há algum ligado.
create table if not exists public.ai_workers (
  id text primary key check (length(id) between 1 and 120),
  kinds text[] not null default '{}',
  device text not null default '' check (length(device) <= 200),
  last_seen_at timestamptz not null default now()
);

-- Reserva atômica: dois workers nunca pegam a mesma tarefa.
create or replace function public.claim_ai_job(p_worker text, p_kinds text[])
returns setof public.ai_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Tarefas abandonadas (worker desligado no meio) voltam para a fila.
  update public.ai_jobs
     set status = 'queued', worker_id = null, stage = null, percent = null,
         detail = 'Retomada: o PC anterior parou de responder.'
   where status = 'running' and heartbeat_at < now() - interval '10 minutes';

  return query
  update public.ai_jobs j
     set status = 'running', worker_id = p_worker, started_at = now(),
         heartbeat_at = now(), detail = 'Iniciando no PC', error = null
   where j.id = (
     select id from public.ai_jobs
      where status = 'queued' and kind = any(p_kinds)
      order by (kind = 'segment_page') desc, created_at
      limit 1
      for update skip locked)
  returning j.*;
end;
$$;

alter table public.ai_jobs enable row level security;
alter table public.ai_workers enable row level security;
revoke all on public.ai_jobs, public.ai_workers from public, anon, authenticated;
grant select, insert, update, delete on public.ai_jobs, public.ai_workers to service_role;
revoke all on function public.claim_ai_job(text, text[]) from public, anon, authenticated;
grant execute on function public.claim_ai_job(text, text[]) to service_role;

comment on table public.ai_jobs is
  'Fila de segmentação e treino: o site enfileira, o worker do PC com GPU executa.';
notify pgrst, 'reload schema';
commit;
