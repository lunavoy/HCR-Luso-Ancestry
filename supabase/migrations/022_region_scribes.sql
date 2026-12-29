-- Escriba por região: um livro pode ter vários escribas (padres, oficiais).
-- A atribuição é por região do documento — cada região identifica quem
-- escreveu aquele trecho e em que função (paróco, oficial do registo…).
-- Dado de nível intermediário: visível só com "informações detalhadas".

alter table public.regions
  add column if not exists scribe_id uuid references public.scribes(id) on delete set null,
  add column if not exists scribe_role text;

create index if not exists regions_scribe_idx on public.regions (scribe_id);
