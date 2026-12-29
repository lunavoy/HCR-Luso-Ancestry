begin;
do $$
begin
 if to_regclass('public.events_legacy_086') is not null then
  lock table public.events_legacy_086 in access exclusive mode;
  if exists(select from public.events_legacy_086) then raise exception 'Tabela experimental contém dados'; end if;
  drop table public.events_legacy_086 restrict;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
