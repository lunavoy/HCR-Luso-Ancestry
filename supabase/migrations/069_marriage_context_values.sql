begin;

create table if not exists public.occupations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  name_key text not null unique
);
alter table public.occupations enable row level security;
revoke all on public.occupations from public, anon, authenticated;
grant select, insert on public.occupations to service_role;
insert into public.occupations (name, name_key)
values ('Lavrador', 'lavrador')
on conflict (name_key) do nothing;

alter table public.record_field_mentions
  add column if not exists age_years smallint check (age_years between 0 and 130),
  add column if not exists civil_status text check (
    civil_status in ('single', 'widowed', 'married', 'divorced', 'separated', 'other')),
  add column if not exists occupation_id uuid references public.occupations(id),
  add column if not exists place_id uuid references public.places(id),
  add column if not exists person_id uuid references public.persons(id);
alter table public.record_field_mentions
  add constraint record_field_mentions_one_typed_value
    check (num_nonnulls(age_years, civil_status, occupation_id, place_id, person_id) <= 1);

alter table public.record_persons
  add column if not exists context_mention_id uuid references public.record_field_mentions(id) on delete cascade;
create index if not exists record_mentions_occupation_idx on public.record_field_mentions (occupation_id) where occupation_id is not null;
create index if not exists record_mentions_place_idx on public.record_field_mentions (place_id) where place_id is not null;
create index if not exists record_mentions_person_idx on public.record_field_mentions (person_id) where person_id is not null;
create index if not exists record_persons_context_mention_idx on public.record_persons (context_mention_id) where context_mention_id is not null;

-- Persiste pessoa, evidência, classificação e voto na mesma transação.
create or replace function public.store_marriage_mention(
  mention_rows jsonb, new_person jsonb, image_id uuid, actor_id uuid, event jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if jsonb_typeof(new_person) = 'object' then
    insert into public.persons (id, name)
    values ((new_person->>'id')::uuid, new_person->>'name')
    on conflict (id) do nothing;
  end if;

  insert into public.record_field_mentions (
    id, record_id, group_key, field_name, line_id, token_start, token_end, char_start, char_end,
    text, seq, age_years, civil_status, occupation_id, place_id, person_id
  )
  select id, record_id, group_key, field_name, line_id, token_start, token_end, char_start, char_end,
         text, seq, age_years, civil_status, occupation_id, place_id, person_id
  from jsonb_populate_recordset(null::public.record_field_mentions, mention_rows);

  insert into public.workspace_changes (page_id, user_id, changes)
  values (image_id, actor_id, jsonb_build_array(event));
end;
$$;

-- Permissões verificadas na API e função reservada ao backend.
revoke all on function public.store_marriage_mention(jsonb, jsonb, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.store_marriage_mention(jsonb, jsonb, uuid, uuid, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
