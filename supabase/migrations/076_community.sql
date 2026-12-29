begin;

create table public.community_categories (
  key text primary key,
  name text not null,
  sort_order smallint not null unique
);

insert into public.community_categories (key, name, sort_order) values
  ('paleografia', 'Paleografia e caligrafia histórica', 1),
  ('transcricao', 'Transcrição e revisão documental', 2),
  ('genealogia', 'Genealogia e pesquisa familiar', 3),
  ('relacoes', 'Relações familiares e sociais', 4),
  ('geografia', 'Geografia e história de Portugal', 5),
  ('freguesias', 'Freguesias antigas e localidades', 6),
  ('batismos', 'Registros de batismo', 7),
  ('casamentos', 'Registros de casamento', 8),
  ('obitos', 'Registros de óbito', 9),
  ('fontes', 'Pesquisa e cruzamento de fontes', 10),
  ('documentos', 'Ajuda com documentos', 11),
  ('plataforma', 'Ajuda com a plataforma', 12),
  ('descobertas', 'Descobertas e compartilhamento histórico', 13);

create table public.community_discussions (
  id uuid primary key default gen_random_uuid(),
  author_id uuid references auth.users(id) on delete set null,
  category_key text not null references public.community_categories(key),
  title text not null check (length(btrim(title)) between 4 and 160),
  body text not null check (length(btrim(body)) between 10 and 12000),
  tags text[] not null default '{}' check (cardinality(tags) <= 6),
  document_id uuid references public.documents(id) on delete set null,
  page_id uuid references public.images(id) on delete set null,
  record_id uuid references public.records(id) on delete set null,
  place_id uuid references public.places(id) on delete set null,
  person_id uuid references public.persons(id) on delete set null,
  relationship_id uuid references public.person_relationships(id) on delete set null,
  researcher_id uuid references auth.users(id) on delete set null,
  accepted_reply_id uuid,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  hidden_at timestamptz,
  source_removed boolean not null default false,
  unique (author_id, request_id)
);

create index community_discussions_recent_idx on public.community_discussions(created_at desc, id);
create index community_discussions_category_idx on public.community_discussions(category_key, created_at desc);
create index community_discussions_document_idx on public.community_discussions(document_id) where document_id is not null;
create index community_discussions_page_idx on public.community_discussions(page_id) where page_id is not null;
create index community_discussions_record_idx on public.community_discussions(record_id) where record_id is not null;
create index community_discussions_place_idx on public.community_discussions(place_id) where place_id is not null;
create index community_discussions_person_idx on public.community_discussions(person_id) where person_id is not null;
create index community_discussions_relationship_idx on public.community_discussions(relationship_id) where relationship_id is not null;
create index community_discussions_researcher_idx on public.community_discussions(researcher_id) where researcher_id is not null;
create index community_discussions_search_idx on public.community_discussions using gin (
  to_tsvector('portuguese', title || ' ' || body)
);

create table public.community_replies (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references public.community_discussions(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  parent_id uuid,
  body text not null check (length(btrim(body)) between 2 and 8000),
  record_id uuid references public.records(id) on delete set null,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  hidden_at timestamptz,
  source_removed boolean not null default false,
  unique (id, discussion_id),
  unique (author_id, request_id),
  foreign key (parent_id, discussion_id) references public.community_replies(id, discussion_id) on delete cascade
);

create index community_replies_discussion_idx on public.community_replies(discussion_id, parent_id, created_at, id);
create index community_replies_record_idx on public.community_replies(record_id) where record_id is not null;

alter table public.community_discussions add constraint community_discussions_solution_fk
  foreign key (accepted_reply_id, id) references public.community_replies(id, discussion_id)
  on delete set null (accepted_reply_id);

create table public.community_follows (
  discussion_id uuid not null references public.community_discussions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, discussion_id)
);
create index community_follows_discussion_idx on public.community_follows(discussion_id);

create table public.community_solution_events (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references public.community_discussions(id) on delete cascade,
  reply_id uuid references public.community_replies(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index community_solution_events_discussion_idx on public.community_solution_events(discussion_id, created_at desc);
create index community_solution_events_reply_idx on public.community_solution_events(reply_id) where reply_id is not null;

create table public.community_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  reply_id uuid not null references public.community_replies(id) on delete cascade,
  kind text not null check (kind in ('new_reply', 'solution')),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, reply_id, kind)
);
create index community_notifications_user_idx on public.community_notifications(user_id, created_at desc, id);
create index community_notifications_reply_idx on public.community_notifications(reply_id);

create table public.community_reports (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references public.community_discussions(id) on delete cascade,
  reply_id uuid,
  reporter_id uuid references auth.users(id) on delete set null,
  reason text not null check (reason in ('spam', 'inadequado', 'privacidade', 'outro')),
  note text not null default '' check (length(note) <= 500),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (reply_id, discussion_id) references public.community_replies(id, discussion_id) on delete cascade,
  unique nulls not distinct (discussion_id, reply_id, reporter_id)
);
create index community_reports_pending_idx on public.community_reports(created_at) where resolved_at is null;
create index community_reports_discussion_idx on public.community_reports(discussion_id);

create table public.community_moderation_events (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references public.community_discussions(id) on delete cascade,
  reply_id uuid references public.community_replies(id) on delete set null,
  report_id uuid references public.community_reports(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('hide', 'restore', 'close', 'open', 'categorize', 'dismiss_report')),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  detail text,
  created_at timestamptz not null default now()
);
create index community_moderation_events_discussion_idx on public.community_moderation_events(discussion_id, created_at desc);

alter table public.community_categories enable row level security;
alter table public.community_discussions enable row level security;
alter table public.community_replies enable row level security;
alter table public.community_follows enable row level security;
alter table public.community_solution_events enable row level security;
alter table public.community_notifications enable row level security;
alter table public.community_reports enable row level security;
alter table public.community_moderation_events enable row level security;

revoke all on public.community_categories, public.community_discussions, public.community_replies,
  public.community_follows, public.community_solution_events, public.community_notifications,
  public.community_reports, public.community_moderation_events from public, anon, authenticated;
grant select on public.community_categories, public.community_solution_events, public.community_moderation_events to service_role;
grant select, insert, update on public.community_discussions, public.community_replies,
  public.community_reports, public.community_notifications to service_role;
grant insert on public.community_solution_events, public.community_moderation_events to service_role;
grant select, insert, update, delete on public.community_follows to service_role;

create function public.community_document_visible(p_document_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_document_id is null or exists (
    select 1 from public.documents d join public.collections c on c.id = d.collection_id
    where d.id = p_document_id and c.is_private is not true
  );
$$;

create function public.community_keep_removed_source_private()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.document_id is not null and new.document_id is null then
    new.source_removed := true;
  end if;
  return new;
end;
$$;
create trigger community_keep_removed_source_private before update of document_id on public.community_discussions
for each row execute function public.community_keep_removed_source_private();

create function public.community_hide_reply_with_removed_source()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.record_id is not null and new.record_id is null then
    new.source_removed := true;
  end if;
  return new;
end;
$$;
create trigger community_hide_reply_with_removed_source before update of record_id on public.community_replies
for each row execute function public.community_hide_reply_with_removed_source();

create view public.community_visible_replies with (security_invoker = true) as
select r.*,
  (r.hidden_at is not null or parent.hidden_at is not null) as hidden,
  (not r.source_removed and not coalesce(parent.source_removed, false)
    and (r.record_id is null or public.community_document_visible(src.document_id))
    and (parent.record_id is null or public.community_document_visible(parent_src.document_id))) as source_visible
from public.community_replies r
left join public.records src on src.id = r.record_id
left join public.community_replies parent on parent.id = r.parent_id
left join public.records parent_src on parent_src.id = parent.record_id;

create view public.community_discussion_cards with (security_invoker = true) as
select d.id, d.author_id, d.category_key, c.name as category_name, d.title, d.body, d.tags,
  d.created_at, d.closed_at, d.hidden_at, d.document_id, d.page_id, d.record_id, d.place_id,
  d.person_id, d.relationship_id, d.researcher_id, d.source_removed,
  case when not solution.hidden and solution.source_visible then solution.id end as accepted_reply_id,
  counts.reply_count,
  case when not solution.hidden and solution.source_visible then 'answered'
       when counts.reply_count > 0 then 'discussion' else 'unanswered' end as status
from public.community_discussions d
join public.community_categories c on c.key = d.category_key
left join public.community_visible_replies solution on solution.id = d.accepted_reply_id
cross join lateral (
  select count(*)::int as reply_count from public.community_visible_replies r
  where r.discussion_id = d.id and r.parent_id is null and not r.hidden and r.source_visible
) counts
where not d.source_removed and public.community_document_visible(d.document_id);

create view public.community_alerts with (security_invoker = true) as
select n.id, n.user_id, n.kind, n.created_at, n.read_at, n.reply_id, d.id as discussion_id, d.title
from public.community_notifications n
join public.community_visible_replies r on r.id = n.reply_id
join public.community_discussions d on d.id = r.discussion_id
where not r.hidden and r.source_visible and d.hidden_at is null and not d.source_removed
  and public.community_document_visible(d.document_id)
  and (n.kind <> 'solution' or d.accepted_reply_id = n.reply_id);

create view public.community_moderation_queue with (security_invoker = true) as
select q.id, q.discussion_id, q.reply_id, q.reason, q.note, q.created_at, d.title,
  coalesce(r.body, d.body) as body
from public.community_reports q
join public.community_discussions d on d.id = q.discussion_id
left join public.community_visible_replies r on r.id = q.reply_id
where q.resolved_at is null and not d.source_removed and public.community_document_visible(d.document_id)
  and (q.reply_id is null or r.source_visible);

create view public.community_moderation_history with (security_invoker = true) as
select e.id, e.discussion_id, e.reply_id, e.action, e.reason, e.detail, e.created_at, d.title
from public.community_moderation_events e
join public.community_discussions d on d.id = e.discussion_id
left join public.community_visible_replies r on r.id = e.reply_id
where not d.source_removed and public.community_document_visible(d.document_id)
  and (e.reply_id is null or r.source_visible);

create view public.community_reference_options with (security_invoker = true) as
select 'document'::text as kind, d.id, d.title as label, d.id as document_id,
  null::uuid as record_id, null::uuid as person_id, coalesce(c.parish, '') as context
from public.documents d join public.collections c on c.id = d.collection_id where c.is_private is not true
union all
select 'page', i.id, 'Página ' || i.digital_order, i.document_id,
  null, null, coalesce(i.original_filename, '')
from public.images i where public.community_document_visible(i.document_id)
union all
select 'record', r.id, coalesce(nullif(r.record_label, ''), case r.record_type
  when 'baptism' then 'Registro de batismo' when 'marriage' then 'Registro de casamento'
  when 'death' then 'Registro de óbito' else 'Registro paroquial' end), r.document_id,
  r.id, null, coalesce(p.names, '')
from public.records r
left join lateral (
  select string_agg(p.name, ' · ') as names
  from (select rp.name from public.record_persons rp where rp.record_id = r.id order by rp.id limit 4) p
) p on true
where public.community_document_visible(r.document_id)
union all
select 'place', p.id, p.name, null, null, null, coalesce(parent.name, '')
from public.places p left join public.places parent on parent.id = p.parent_id
union all
select 'person', p.id, p.name, null, null, p.id, ''
from public.persons p
where exists (
  select 1 from public.record_persons rp join public.records r on r.id = rp.record_id
  where rp.person_id = p.id and public.community_document_visible(r.document_id)
)
union all
select distinct 'relationship', rel.id, a.name || ' e ' || b.name, r.document_id, r.id, a.id, ''
from public.person_relationships rel
join public.persons a on a.id = rel.person_id
join public.persons b on b.id = rel.related_person_id
join public.relationship_assertions e on e.relationship_id = rel.id
join public.records r on r.id = e.record_id
where public.community_document_visible(r.document_id);

revoke all on public.community_visible_replies, public.community_discussion_cards, public.community_alerts,
  public.community_reference_options, public.community_moderation_queue, public.community_moderation_history from public, anon, authenticated;
grant select on public.community_visible_replies, public.community_discussion_cards, public.community_alerts,
  public.community_reference_options, public.community_moderation_queue, public.community_moderation_history to service_role;

create function public.community_find_references(
  p_kind text, p_query text, p_document uuid default null, p_record uuid default null
)
returns setof public.community_reference_options
language sql stable security invoker set search_path = '' as $$
  select r.* from public.community_reference_options r
  where r.kind = p_kind
    and (p_document is null or r.document_id = p_document)
    and (p_record is null or r.record_id = p_record)
    and (p_query = '' or strpos(lower(concat_ws(' ', r.label, r.context)), lower(p_query)) > 0)
  order by r.label, r.id
  limit 20;
$$;

create function public.community_list_discussions(
  p_user uuid, p_query text default '', p_category text default '', p_filter text default 'recent',
  p_author uuid default null, p_reference_kind text default '', p_reference_id uuid default null,
  p_offset int default 0, p_limit int default 21
)
returns setof public.community_discussion_cards
language sql stable security invoker set search_path = '' as $$
  select d.* from public.community_discussion_cards d
  left join public.workspace_profiles profile on profile.user_id = d.author_id
  left join public.documents doc on doc.id = d.document_id
  left join public.collections collection on collection.id = doc.collection_id
  left join public.places place on place.id = d.place_id
  where d.hidden_at is null
    and (p_category = '' or d.category_key = p_category)
    and (p_filter = 'recent' or p_filter = d.status
      or (p_filter = 'mine' and d.author_id = p_user)
      or (p_filter = 'following' and exists (
        select 1 from public.community_follows f where f.user_id = p_user and f.discussion_id = d.id)))
    and (p_author is null or d.author_id = p_author)
    and (p_reference_id is null or p_reference_id = case p_reference_kind
      when 'document' then d.document_id when 'page' then d.page_id when 'record' then d.record_id
      when 'place' then d.place_id when 'person' then d.person_id when 'relationship' then d.relationship_id
      when 'researcher' then d.researcher_id end)
    and (p_query = '' or to_tsvector('portuguese', d.title || ' ' || d.body) @@ websearch_to_tsquery('portuguese', p_query)
      or strpos(lower(concat_ws(' ', d.title, profile.display_name, doc.title, collection.parish, place.name,
        array_to_string(d.tags, ' '))), lower(p_query)) > 0)
  order by d.created_at desc, d.id
  offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 51);
$$;

create function public.community_create_discussion(p_user uuid, p_request uuid, p_payload jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  found_id uuid;
  new_id uuid;
  book uuid := (p_payload->>'document_id')::uuid;
  page uuid := (p_payload->>'page_id')::uuid;
  record_ref uuid := (p_payload->>'record_id')::uuid;
  relationship_ref uuid := (p_payload->>'relationship_id')::uuid;
begin
  select id into found_id from public.community_discussions where author_id = p_user and request_id = p_request;
  if found_id is not null then return found_id; end if;
  if not public.community_document_visible(book) then
    raise exception using errcode = 'P0002', message = 'Referência documental indisponível.';
  end if;
  if (page is not null and not exists (select 1 from public.images where id = page and document_id = book))
    or (record_ref is not null and not exists (select 1 from public.records where id = record_ref and document_id = book))
    or (relationship_ref is not null and not exists (
      select 1 from public.relationship_assertions a join public.records r on r.id = a.record_id
      where a.relationship_id = relationship_ref and r.document_id = book
    )) then
    raise exception using errcode = '23514', message = 'As referências precisam pertencer ao mesmo livro.';
  end if;

  insert into public.community_discussions(
    author_id, request_id, category_key, title, body, tags, document_id, page_id, record_id,
    place_id, person_id, relationship_id, researcher_id
  ) values (
    p_user, p_request, p_payload->>'category_key', p_payload->>'title', p_payload->>'body',
    array(select jsonb_array_elements_text(coalesce(p_payload->'tags', '[]'::jsonb))), book, page, record_ref,
    (p_payload->>'place_id')::uuid, (p_payload->>'person_id')::uuid, relationship_ref, (p_payload->>'researcher_id')::uuid
  ) on conflict (author_id, request_id) do nothing returning id into new_id;
  if new_id is not null then
    insert into public.community_follows (discussion_id, user_id) values (new_id, p_user) on conflict do nothing;
    return new_id;
  end if;
  select id into found_id from public.community_discussions where author_id = p_user and request_id = p_request;
  return found_id;
end;
$$;

create function public.community_add_reply(
  p_discussion uuid, p_user uuid, p_request uuid, p_body text, p_parent uuid, p_record uuid
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  thread public.community_discussions%rowtype;
  new_id uuid;
begin
  select * into thread from public.community_discussions where id = p_discussion for update;
  if not found or thread.hidden_at is not null or thread.source_removed
    or not public.community_document_visible(thread.document_id) then
    raise exception using errcode = 'P0002', message = 'Discussão indisponível.';
  end if;
  select id into new_id from public.community_replies
    where author_id = p_user and request_id = p_request and discussion_id = p_discussion;
  if new_id is not null then return new_id; end if;
  if thread.closed_at is not null then
    raise exception using errcode = '23514', message = 'Esta discussão está encerrada.';
  end if;
  if p_parent is not null and not exists (
    select 1 from public.community_visible_replies
    where id = p_parent and discussion_id = p_discussion and parent_id is null and not hidden and source_visible
  ) then
    raise exception using errcode = 'P0002', message = 'Resposta indisponível.';
  end if;
  if p_record is not null and not exists (
    select 1 from public.records where id = p_record and public.community_document_visible(document_id)
  ) then
    raise exception using errcode = 'P0002', message = 'Registro indisponível.';
  end if;
  insert into public.community_replies (discussion_id, author_id, request_id, parent_id, body, record_id)
    values (p_discussion, p_user, p_request, p_parent, p_body, p_record) returning id into new_id;
  insert into public.community_notifications (user_id, reply_id, kind)
    select f.user_id, new_id, 'new_reply' from public.community_follows f
    where f.discussion_id = p_discussion and f.user_id <> p_user
    on conflict do nothing;
  return new_id;
end;
$$;

create function public.community_set_solution(p_discussion uuid, p_reply uuid, p_actor uuid, p_moderator boolean)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  thread public.community_discussions%rowtype;
  recipient uuid;
begin
  select * into thread from public.community_discussions where id = p_discussion for update;
  if not found or thread.hidden_at is not null or thread.source_removed
    or not public.community_document_visible(thread.document_id) then
    raise exception using errcode = 'P0002', message = 'Discussão indisponível.';
  end if;
  if thread.author_id is distinct from p_actor and not p_moderator then
    raise exception using errcode = '42501', message = 'Apenas o autor ou a moderação pode marcar a solução.';
  end if;
  if p_reply is not null then
    select author_id into recipient from public.community_visible_replies
      where id = p_reply and discussion_id = p_discussion and parent_id is null and not hidden and source_visible;
    if not found or recipient is null or recipient = thread.author_id or recipient = p_actor then
      raise exception using errcode = '23514', message = 'Escolha uma resposta publicada por outro pesquisador.';
    end if;
  end if;
  if thread.accepted_reply_id is not distinct from p_reply then return; end if;
  update public.community_discussions set accepted_reply_id = p_reply where id = p_discussion;
  insert into public.community_solution_events (discussion_id, reply_id, actor_id) values (p_discussion, p_reply, p_actor);
  if recipient is not null then
    insert into public.community_notifications (user_id, reply_id, kind) values (recipient, p_reply, 'solution')
      on conflict do nothing;
  end if;
end;
$$;

create function public.community_moderate(
  p_discussion uuid, p_actor uuid, p_action text, p_reason text,
  p_reply uuid default null, p_report uuid default null, p_category text default null
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  thread public.community_discussions%rowtype;
begin
  select * into thread from public.community_discussions where id = p_discussion for update;
  if not found or thread.source_removed or not public.community_document_visible(thread.document_id) then
    raise exception using errcode = 'P0002', message = 'Discussão indisponível.';
  end if;
  if p_reply is not null and not exists (
    select 1 from public.community_visible_replies where id = p_reply and discussion_id = p_discussion and source_visible
  ) then
    raise exception using errcode = 'P0002', message = 'Resposta indisponível.';
  end if;
  if p_report is not null and not exists (
    select 1 from public.community_reports where id = p_report and discussion_id = p_discussion
      and reply_id is not distinct from p_reply and resolved_at is null
  ) then
    raise exception using errcode = 'P0002', message = 'Denúncia indisponível.';
  end if;
  if p_action in ('hide', 'restore') then
    if p_reply is null then
      update public.community_discussions set hidden_at = case when p_action = 'hide' then now() end where id = p_discussion;
    else
      update public.community_replies set hidden_at = case when p_action = 'hide' then now() end where id = p_reply;
    end if;
  elsif p_action in ('close', 'open') and p_reply is null then
    update public.community_discussions set closed_at = case when p_action = 'close' then now() end where id = p_discussion;
  elsif p_action = 'categorize' and p_category is not null and p_reply is null then
    update public.community_discussions set category_key = p_category where id = p_discussion;
  elsif p_action <> 'dismiss_report' or p_report is null then
    raise exception using errcode = '23514', message = 'Ação de moderação inválida.';
  end if;
  if p_report is not null then update public.community_reports set resolved_at = now() where id = p_report; end if;
  insert into public.community_moderation_events (discussion_id, reply_id, report_id, actor_id, action, reason, detail)
    values (p_discussion, p_reply, p_report, p_actor, p_action, p_reason, p_category);
end;
$$;

revoke all on function public.community_document_visible(uuid),
  public.community_keep_removed_source_private(), public.community_hide_reply_with_removed_source(),
  public.community_find_references(text, text, uuid, uuid),
  public.community_list_discussions(uuid, text, text, text, uuid, text, uuid, int, int),
  public.community_create_discussion(uuid, uuid, jsonb), public.community_add_reply(uuid, uuid, uuid, text, uuid, uuid),
  public.community_set_solution(uuid, uuid, uuid, boolean), public.community_moderate(uuid, uuid, text, text, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.community_document_visible(uuid),
  public.community_keep_removed_source_private(), public.community_hide_reply_with_removed_source(),
  public.community_find_references(text, text, uuid, uuid),
  public.community_list_discussions(uuid, text, text, text, uuid, text, uuid, int, int),
  public.community_create_discussion(uuid, uuid, jsonb), public.community_add_reply(uuid, uuid, uuid, text, uuid, uuid),
  public.community_set_solution(uuid, uuid, uuid, boolean), public.community_moderate(uuid, uuid, text, text, uuid, uuid, text)
  to service_role;

notify pgrst, 'reload schema';
commit;
