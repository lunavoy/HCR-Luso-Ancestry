begin;

-- As colunas DATE legadas continuam reservadas a datas completas.
alter table public.persons
  add column if not exists birth_date_detail jsonb,
  add column if not exists death_date_detail jsonb;
alter table public.record_content
  add column if not exists event_date_detail jsonb;
alter table public.baptism_record_content
  add column if not exists birth_date_detail jsonb;
alter table public.death_record_content
  add column if not exists burial_date_detail jsonb,
  add column if not exists birth_date_detail jsonb;

create index if not exists record_persons_nubent_idx
  on public.record_persons (person_id, record_id, role)
  where role in ('spouse_a', 'spouse_b');
create index if not exists record_field_mentions_age_idx
  on public.record_field_mentions (record_id, field_name) where age_years is not null;

-- Datas anteriores/posteriores são estritas; intervalos incluem os extremos.
-- Uma referência mensal/anual representa todo o mês/ano.
create or replace function public.historical_date_range(detail jsonb)
returns daterange language sql immutable strict security invoker set search_path = '' as $$
  with bounds as (
    select (detail->>'anchor')::date as start_date,
           coalesce((detail->>'end')::date, (detail->>'anchor')::date) as end_date,
           case detail->>'precision'
             when 'year' then interval '1 year'
             when 'month' then interval '1 month'
             else interval '1 day' end as start_span,
           case coalesce(detail->>'end_precision', detail->>'precision')
             when 'year' then interval '1 year'
             when 'month' then interval '1 month'
             else interval '1 day' end as end_span
  )
  select case coalesce(detail->>'qualifier', 'on')
    when 'before' then daterange(null, start_date, '[)')
    when 'after' then daterange((start_date + start_span)::date, null, '[)')
    when 'between' then daterange(start_date, (end_date + end_span)::date, '[)')
    when 'on' then daterange(start_date, (start_date + start_span)::date, '[)')
  end from bounds
$$;

-- N anos completos em D: nasceu depois de D−(N+1) anos, até D−N anos.
-- Para um evento com mês/ano conhecidos, usa os extremos possíveis do evento.
drop function if exists public.marriage_birth_candidates(uuid[]);
create function public.marriage_birth_candidates(person_ids uuid[])
returns table (
  person_id uuid, record_id uuid, mention_id uuid, line_id uuid, page_id uuid,
  earliest date, latest date, age_years smallint, field_name text, source_text text,
  mention_seq integer
)
language sql stable security invoker set search_path = '' as $$
  select rp.person_id, rp.record_id, m.id, m.line_id, fc.image_id,
    (lower(event.period) - make_interval(years => m.age_years + 1))::date + 1,
    ((upper(event.period) - 1) - make_interval(years => m.age_years))::date,
    m.age_years, m.field_name, m.text, m.seq
  from public.record_persons rp
  join public.records r on r.id = rp.record_id and r.record_type = 'marriage'
  join public.record_content rc on rc.record_id = rp.record_id
  join public.record_field_mentions m on m.record_id = rp.record_id
    and m.field_name = rp.role || '_age' and m.group_key = 'ctx:' || m.field_name
    and m.age_years is not null
  join public.lines l on l.id = m.line_id
  join public.regions a on a.id = l.region_id and a.record_id = r.id
  join public.face_captures fc on fc.id = a.capture_id
  cross join lateral (
    select case
      when rc.event_date is not null then daterange(rc.event_date, rc.event_date, '[]')
      when rc.event_date_detail is not null then public.historical_date_range(rc.event_date_detail)
    end as period
  ) event
  where rp.person_id = any(person_ids) and rp.role in ('spouse_a','spouse_b')
    and (rc.event_date_detail is not null or rc.event_date is not null)
    and not lower_inf(event.period) and not upper_inf(event.period)
$$;

revoke all on function public.historical_date_range(jsonb), public.marriage_birth_candidates(uuid[])
  from public, anon, authenticated;
grant execute on function public.historical_date_range(jsonb), public.marriage_birth_candidates(uuid[])
  to service_role;
notify pgrst, 'reload schema';
commit;
