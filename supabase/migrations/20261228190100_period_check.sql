begin;
create function public.check_parish_period() returns trigger language plpgsql set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.place_id::text || new.kind,0));
  if exists(select 1 from public.parish_periods p
    where p.place_id=new.place_id and p.kind=new.kind and p.id<>new.id
      and p.first_year<=new.last_year and p.last_year>=new.first_year
      and p.available<>new.available) then
    raise exception using errcode='23514',message='Contradictory coverage';
  end if;
  return new;
end $$;
create trigger check_parish_period before insert or update on public.parish_periods
for each row execute function public.check_parish_period();
commit;
