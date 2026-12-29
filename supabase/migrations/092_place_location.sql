-- 092_place_location.sql — pins e precisão temporal para lugares dependentes.
--
-- A aba Cadastro de Locais da Geografia precisa de coordenadas opcionais para
-- aldeias, lugares e topônimos (pins sobre a freguesia pai) e de registrar a
-- precisão das datas de vigência (exata, aproximada "c.", século, intervalo).
-- Aditiva; aplicar manualmente no SQL Editor do Supabase.
begin;

alter table public.places
  add column if not exists latitude double precision,
  add column if not exists longitude double precision,
  add column if not exists valid_from_precision text,
  add column if not exists valid_to_precision text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_latitude_range' and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_latitude_range check (latitude is null or latitude between -90 and 90);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_longitude_range' and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_longitude_range check (longitude is null or longitude between -180 and 180);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_coordinate_pair' and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_coordinate_pair
      check ((latitude is null) = (longitude is null));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_valid_from_precision_check' and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_valid_from_precision_check
      check (valid_from_precision is null or valid_from_precision in ('exact','approx','century','range'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'places_valid_to_precision_check' and conrelid = 'public.places'::regclass
  ) then
    alter table public.places
      add constraint places_valid_to_precision_check
      check (valid_to_precision is null or valid_to_precision in ('exact','approx','century','range'));
  end if;
end $$;

commit;
