begin;

create table if not exists public.person_name_variants (
  variant_key text primary key,
  variant text not null check (length(btrim(variant)) between 1 and 80),
  standard_key text not null,
  standard_name text not null check (length(btrim(standard_name)) between 1 and 80),
  source_reference text not null check (length(btrim(source_reference)) between 1 and 300)
);

create index if not exists person_name_variants_standard_idx
  on public.person_name_variants (standard_key);

alter table public.person_name_variants enable row level security;
revoke all on public.person_name_variants from public, anon, authenticated;
grant select, insert on public.person_name_variants to service_role;

insert into public.person_name_variants
  (variant_key, variant, standard_key, standard_name, source_reference)
values
  ('jose', 'Jose', 'jose', 'José', 'Grafia sem acento informada para o acervo'),
  ('joze', 'Joze', 'jose', 'José', 'Livro de batismos de Santa Valha, 1889, Joze Joaquim'),
  ('luisa', 'Luisa', 'luisa', 'Luísa', 'Grafia sem acento informada para o acervo'),
  ('luiza', 'Luíza', 'luisa', 'Luísa', 'Variante informada para o acervo'),
  ('manoel', 'Manoel', 'manuel', 'Manuel', 'https://palmares.ifch.unicamp.br/pf-palmares/pgb/2021-11/Nomes%20pr%C3%B3prios_0.pdf'),
  ('johann', 'Johann', 'joao', 'João', 'Equivalência entre idiomas informada para o acervo'),
  ('ieronimo', 'Ierônimo', 'jeronimo', 'Jerônimo', 'Grafia histórica informada para o acervo'),
  ('yeronimo', 'Yerônimo', 'jeronimo', 'Jerônimo', 'Grafia histórica informada para o acervo')
on conflict (variant_key) do nothing;

notify pgrst, 'reload schema';
commit;
