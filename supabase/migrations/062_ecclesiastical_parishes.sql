-- Paróquias eclesiásticas e grafias fornecidas para o acervo.
begin;

do $$
declare
  entry record;
  civil_id uuid;
  parish_id uuid;
begin
  for entry in
    select * from (values
      ('171220', 'Santa Valha', 'Santa Eulália', null),
      ('171235', 'Tinhela', 'Nossa Senhora de Assunção', 'Nossa Senhora d''Assumpção')
    ) as seed(code, civil_name, parish_name, historical_name)
  loop
    select id into parish_id from public.places
    where kind = 'paroquia' and freguesia_code = entry.code and name = entry.parish_name
    order by id limit 1;

    if not exists (select 1 from public.places
      where kind in ('freguesia', 'freguesia_atual')
        and freguesia_code = entry.code and name = entry.civil_name) then
      raise exception 'Freguesia não encontrada: % (%)', entry.civil_name, entry.code;
    end if;

    if parish_id is null then
      insert into public.places (name, kind, freguesia_code, concelho_code, distrito_code)
      values (entry.parish_name, 'paroquia', entry.code, '1712', '17')
      returning id into parish_id;
    end if;

    for civil_id in
      select id from public.places where kind in ('freguesia', 'freguesia_atual')
        and freguesia_code = entry.code and name = entry.civil_name
    loop
      insert into public.place_relationships
        (subject_place_id, target_place_id, relationship_type, source_reference)
      values (civil_id, parish_id, 'ecclesiastical_parish', 'Cadastro editorial do acervo')
      on conflict do nothing;
    end loop;

    if entry.historical_name is not null then
      insert into public.place_name_variants (place_id, name, name_type, source_reference)
      values (parish_id, entry.historical_name, 'historical_name', 'Grafia informada para livros de Tinhela')
      on conflict do nothing;
    end if;
  end loop;
end $$;

commit;
