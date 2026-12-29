begin;

alter table public.record_field_mentions
  add column if not exists assertion_value text
    check (assertion_value in ('yes', 'no'));

alter table public.record_field_mentions
  drop constraint if exists record_field_mentions_one_typed_value;
alter table public.record_field_mentions
  add constraint record_field_mentions_one_typed_value
    check (num_nonnulls(age_years, civil_status, occupation_id, place_id, person_id, assertion_value) <= 1);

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
    text, seq, age_years, civil_status, occupation_id, place_id, person_id, assertion_value
  )
  select id, record_id, group_key, field_name, line_id, token_start, token_end, char_start, char_end,
         text, seq, age_years, civil_status, occupation_id, place_id, person_id, assertion_value
  from jsonb_populate_recordset(null::public.record_field_mentions, mention_rows);

  insert into public.workspace_changes (page_id, user_id, changes)
  values (image_id, actor_id, jsonb_build_array(event));
end;
$$;

commit;
