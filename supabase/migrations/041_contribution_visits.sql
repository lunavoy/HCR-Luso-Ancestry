-- Personal resume metadata. Validation events (038), not visits, award credit.
create table if not exists public.contribution_visits (
  user_id uuid not null references auth.users(id) on delete cascade,
  page_id uuid not null references public.images(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  stage text not null check (stage in ('regions','lines','characters','validation','completion')),
  editor_tab text not null check (editor_tab in ('flow','transcription','annotations','page','syntax')),
  annotation_id uuid,
  record_id uuid references public.records(id) on delete set null,
  opened_at timestamptz not null,
  primary key (user_id,page_id)
);
alter table public.contribution_visits add column if not exists record_id uuid references public.records(id) on delete set null;
create index if not exists contribution_visits_user_opened_idx
  on public.contribution_visits (user_id,opened_at desc);
create index if not exists contribution_visits_document_idx on public.contribution_visits(document_id);
create index if not exists contribution_visits_page_idx on public.contribution_visits(page_id);
create index if not exists contribution_visits_record_idx on public.contribution_visits(record_id) where record_id is not null;
create index if not exists line_validation_events_user_idx on public.line_validation_events(user_id,id);
alter table public.contribution_visits enable row level security;
-- Like workspace_changes, all API access goes through authenticated FastAPI.
-- Neither another collaborator nor an administrator can query another account's
-- resume history through this endpoint. The user id always comes from Auth.
revoke all on public.contribution_visits from public,anon,authenticated;
grant select,insert,update on public.contribution_visits to service_role;

create or replace function public.keep_latest_contribution_visit()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.opened_at < old.opened_at then return old; end if;
  return new;
end;
$$;
revoke all on function public.keep_latest_contribution_visit() from public,anon,authenticated;
drop trigger if exists contribution_visits_latest on public.contribution_visits;
create trigger contribution_visits_latest before update on public.contribution_visits
  for each row execute function public.keep_latest_contribution_visit();

-- Aggregate near the data instead of transferring large audit JSON to FastAPI.
create or replace function public.personal_contribution_totals(p_user_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with events as (
    select line_id,page_id,transcription_id,decision
    from public.line_validation_events where user_id=p_user_id
  ), versions as (
    select e.line_id,t.is_verified from events e
    join public.line_transcriptions t on t.id=e.transcription_id
    where e.decision='confirmed' and t.is_current and t.source='human'
  ), audits as (
    select page_id,changes from public.workspace_changes where user_id=p_user_id
  ), edits as (
    select item->>'id' as id,item->'before' as before,item->'after' as after
    from audits cross join lateral jsonb_array_elements(
      case when jsonb_typeof(changes)='array' then changes else '[]'::jsonb end
    ) item
  )
  select jsonb_build_object(
    'confirmedLines',(select count(distinct line_id) from versions where is_verified),
    'awaitingSecondReading',(select count(distinct v.line_id) from versions v where not v.is_verified
      and not exists(select 1 from versions c where c.line_id=v.line_id and c.is_verified)),
    'doubtsMarked',(select count(distinct line_id) from events where decision='ambiguity_marked'),
    'pagesContributed',(select count(*) from (select page_id from events union select page_id from audits) pages),
    'geometriesAdjusted',(select count(distinct id) from edits where after->>'type' in ('region','line','word')
      and jsonb_typeof(after->'polygon')='array' and after->'polygon' <> '[]'::jsonb
      and after->'polygon' is distinct from before->'polygon'),
    'wordsWorked',(select count(distinct id) from edits where after->>'type'='word' and (
      (after->>'corrected_text' is not null and after->>'corrected_text' is distinct from before->>'corrected_text') or
      (after->>'text' is not null and after->>'text' is distinct from before->>'text') or
      (after->>'context_label' is not null and after->>'context_label' is distinct from before->>'context_label') or
      (after->>'token_kind' is not null and after->>'token_kind' is distinct from before->>'token_kind')))
  );
$$;
revoke all on function public.personal_contribution_totals(uuid) from public,anon,authenticated;
grant execute on function public.personal_contribution_totals(uuid) to service_role;
