begin;

alter table public.places
  add column if not exists cemetery_details jsonb;

create index if not exists places_cemetery_parent_idx
  on public.places (parent_id) where kind = 'cemiterio';

commit;
