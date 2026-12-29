begin;
alter table public.occupations add column if not exists description text
    check (description is null or length(btrim(description)) between 1 and 600);

insert into public.occupations (name, name_key, description)
values
    ('Jornaleiro(a)', 'jornaleiro(a)', 'Trabalhador rural remunerado por jornada de trabalho.'),
    ('Doméstica', 'doméstica', 'Mulher que presta serviços domésticos contínuos, sem finalidade lucrativa, para uma família no âmbito da residência.')
on conflict (name_key) do update
set description = coalesce(public.occupations.description, excluded.description);

notify pgrst, 'reload schema';
commit;
