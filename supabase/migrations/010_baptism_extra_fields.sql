-- Novos campos de baptism_record_content:
-- estado civil das pessoas citadas, local do casamento dos pais e
-- local de nascimento do batizando.

alter table public.baptism_record_content
  add column if not exists birth_place text,
  add column if not exists father_civil_status text,
  add column if not exists mother_civil_status text,
  add column if not exists parents_marriage_place text,
  add column if not exists godfather_civil_status text,
  add column if not exists godmother_civil_status text,
  add column if not exists witness_a_civil_status text,
  add column if not exists witness_b_civil_status text;

commit;
