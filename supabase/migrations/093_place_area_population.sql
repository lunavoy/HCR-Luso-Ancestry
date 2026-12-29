-- 093: área e população das unidades territoriais + situação "unida".
alter table public.places
  add column if not exists area_km2 numeric,
  add column if not exists population integer;

alter table public.places drop constraint if exists places_administrative_status_check;
alter table public.places
  add constraint places_administrative_status_check
  check (administrative_status in ('active','extinct','historical','unknown','unida'));
