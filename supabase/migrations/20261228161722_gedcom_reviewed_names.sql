begin;

alter table public.family_people
  alter column name drop not null,
  add column name_title text,
  add column given_names text,
  add column surnames text,
  add column name_suffix text;

notify pgrst, 'reload schema';

commit;
