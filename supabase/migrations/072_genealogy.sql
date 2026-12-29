begin;

create table if not exists public.genealogy_parent_sets (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references public.persons(id) on delete restrict,
  label text not null check (length(btrim(label)) between 1 and 120),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, child_id)
);

create unique index if not exists genealogy_one_primary_parent_set
  on public.genealogy_parent_sets(child_id) where is_primary;
create index if not exists genealogy_parent_sets_child_idx on public.genealogy_parent_sets(child_id);

create table if not exists public.person_relationships (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.persons(id) on delete restrict,
  related_person_id uuid not null references public.persons(id) on delete restrict,
  category text not null check (category in ('parent_child','couple','social','legal','other')),
  type text not null check (length(btrim(type)) between 1 and 80),
  direction text not null check (direction in ('directed','reciprocal')),
  parent_role text check (parent_role in ('mother','father')),
  parent_set_id uuid,
  start_date date,
  end_date date,
  status text not null default 'confirmed' check (status in ('confirmed','documented','inferred','disputed')),
  created_at timestamptz not null default now(),
  check (person_id <> related_person_id),
  check (start_date is null or end_date is null or end_date >= start_date),
  check (category <> 'parent_child' or (type in ('biological','adopted','step','guardianship','foster','unknown') and direction = 'directed')),
  check ((parent_set_id is not null) = (category = 'parent_child')),
  check (category = 'parent_child' or parent_role is null),
  check (direction <> 'reciprocal' or person_id < related_person_id),
  foreign key (parent_set_id, person_id) references public.genealogy_parent_sets(id, child_id) on delete restrict,
  unique nulls not distinct (person_id, related_person_id, category, type, direction, parent_set_id, parent_role, start_date, end_date)
);

create index if not exists person_relationships_related_idx on public.person_relationships(related_person_id, category);
create index if not exists person_relationships_set_idx on public.person_relationships(parent_set_id, person_id) where parent_set_id is not null;

create table if not exists public.relationship_assertions (
  id uuid primary key default gen_random_uuid(),
  relationship_id uuid not null references public.person_relationships(id) on delete restrict,
  record_id uuid not null references public.records(id) on delete restrict,
  mention_id uuid references public.record_field_mentions(id) on delete set null,
  original_text text not null check (length(btrim(original_text)) > 0),
  interpretation text,
  historical_term text,
  confidence smallint check (confidence between 1 and 10),
  verification_status text not null default 'confirmed' check (verification_status in ('confirmed','documented','inferred','disputed')),
  verified_by uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  unique nulls not distinct (relationship_id, record_id, mention_id, original_text, interpretation, historical_term, verification_status)
);

create index if not exists relationship_assertions_record_idx on public.relationship_assertions(record_id);
create index if not exists relationship_assertions_mention_idx on public.relationship_assertions(mention_id) where mention_id is not null;
create index if not exists record_persons_person_record_idx on public.record_persons(person_id, record_id);

alter table public.genealogy_parent_sets enable row level security;
alter table public.person_relationships enable row level security;
alter table public.relationship_assertions enable row level security;
revoke all on public.genealogy_parent_sets, public.person_relationships, public.relationship_assertions
  from public, anon, authenticated;
grant select, insert, update on public.genealogy_parent_sets, public.person_relationships, public.relationship_assertions to service_role;

-- O serviço exige autorização de administração e vincula os dois participantes
-- ao assento. A checagem também vale na função transacional.
create or replace function public.save_genealogy_relationship(p_link jsonb, p_source jsonb, p_actor uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  subject_id uuid := (p_link->>'person_id')::uuid;
  relative_id uuid := (p_link->>'related_person_id')::uuid;
  source_id uuid := (p_source->>'record_id')::uuid;
  excerpt_id uuid := (p_source->>'mention_id')::uuid;
  set_id uuid := (p_link->>'parent_set_id')::uuid;
  family_category text := p_link->>'category';
  family_type text := p_link->>'type';
  link_id uuid;
begin
  if subject_id = relative_id or not exists (select 1 from public.record_persons where record_id = source_id and person_id = subject_id)
    or not exists (select 1 from public.record_persons where record_id = source_id and person_id = relative_id)
    or (excerpt_id is not null and not exists (select 1 from public.record_field_mentions where id = excerpt_id and record_id = source_id)) then
    raise exception using errcode = '23514', message = 'O assento precisa identificar as duas pessoas e conter o trecho citado.';
  end if;

  if family_category = 'parent_child' then
    perform pg_advisory_xact_lock(hashtext('genealogy_parent_child'));
    if family_type in ('biological','adopted','unknown') and exists (
      with recursive ancestors(id) as (
        select relative_id
        union
        select r.related_person_id from public.person_relationships r join ancestors a on a.id = r.person_id
        where r.category = 'parent_child' and r.type in ('biological','adopted','unknown') and r.status <> 'disputed'
      ) select 1 from ancestors where id = subject_id
    ) then
      raise exception using errcode = '23514', message = 'O vínculo fecharia um ciclo de filiação.';
    end if;

    if set_id is null then
      select id into set_id from public.genealogy_parent_sets
        where child_id = subject_id and is_primary;
      if set_id is null then
        insert into public.genealogy_parent_sets(child_id, label, is_primary)
        values (subject_id, 'Filiação principal', true) returning id into set_id;
      end if;
    elsif not exists (select 1 from public.genealogy_parent_sets where id = set_id) then
      insert into public.genealogy_parent_sets(id, child_id, label)
      values (set_id, subject_id, coalesce(nullif(p_link->>'parent_set_label', ''), 'Filiação alternativa'));
    end if;
  end if;

  insert into public.person_relationships(person_id, related_person_id, category, type, direction, parent_role, parent_set_id, start_date, end_date, status)
  values (subject_id, relative_id, family_category, family_type, p_link->>'direction', p_link->>'parent_role', set_id,
          (p_link->>'start_date')::date, (p_link->>'end_date')::date, coalesce(p_link->>'status', 'confirmed'))
  on conflict (person_id, related_person_id, category, type, direction, parent_set_id, parent_role, start_date, end_date)
  do update set status = excluded.status
  returning id into link_id;

  insert into public.relationship_assertions(relationship_id, record_id, mention_id, original_text, interpretation, historical_term, verification_status, verified_by, notes)
  values (link_id, source_id, excerpt_id, p_source->>'original_text', p_source->>'interpretation', p_source->>'historical_term',
          coalesce(p_link->>'status', 'confirmed'), p_actor, p_source->>'notes')
  on conflict do nothing;
  return link_id;
end;
$$;

revoke all on function public.save_genealogy_relationship(jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.save_genealogy_relationship(jsonb, jsonb, uuid) to service_role;
notify pgrst, 'reload schema';
commit;
