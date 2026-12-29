-- STV-04/05/06/07: contexto de palavra, validação por usuário e decisões de HTR.
alter table public.words
  add column if not exists context_label text;
alter table public.words drop constraint if exists words_context_label_check;
alter table public.words add constraint words_context_label_check check (
  context_label is null or context_label in (
    'baptized_name', 'father_name', 'mother_name', 'godfather_name',
    'godmother_name', 'witness_name', 'place', 'occupation', 'date',
    'clergy_name', 'relationship', 'other'
  )
);
comment on column public.words.context_label is
  'Papel contextual fixo da palavra. Não substitui entity_type, geometria ou vínculo a record_id.';

alter table public.lines
  add column if not exists is_ambiguous boolean not null default false,
  add column if not exists ambiguity_marked_by uuid references auth.users(id) on delete set null,
  add column if not exists ambiguous_at timestamptz;

alter table public.line_transcriptions
  add column if not exists prediction_action text;
alter table public.line_transcriptions drop constraint if exists line_transcriptions_prediction_action_check;
alter table public.line_transcriptions add constraint line_transcriptions_prediction_action_check
  check (prediction_action is null or prediction_action in ('accepted', 'edited', 'rejected'));

create table if not exists public.line_validation_events (
  id bigint generated always as identity primary key,
  page_id uuid not null,
  line_id uuid not null,
  transcription_id uuid not null,
  user_id uuid references auth.users(id) on delete set null,
  decision text not null check (decision in ('confirmed', 'ambiguity_marked')),
  created_at timestamptz not null default now(),
  unique (transcription_id, user_id, decision)
);
create index if not exists line_validation_events_line_idx
  on public.line_validation_events (line_id, created_at desc);
create index if not exists line_validation_events_version_idx
  on public.line_validation_events (transcription_id, decision, user_id);

create table if not exists public.line_revision_history (
  id bigint generated always as identity primary key,
  page_id uuid not null,
  line_id uuid not null,
  revision_no integer not null check (revision_no > 0),
  polygon jsonb not null,
  baseline jsonb not null,
  transcription_snapshot jsonb,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  unique (line_id, revision_no)
);
create index if not exists line_revision_history_line_idx
  on public.line_revision_history (line_id, revision_no desc);

-- Registo da reserva ativa do livro e dos ciclos executados no conjunto reservado.
create table if not exists public.training_book_reservations (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete restrict,
  reserved_by uuid references auth.users(id) on delete set null,
  reserved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'reserved'
    check (status in ('reserved', 'released', 'completed', 'expired')),
  released_at timestamptz
);
create unique index if not exists training_one_active_reservation_idx
  on public.training_book_reservations (status) where status = 'reserved';
create index if not exists training_reservation_document_idx
  on public.training_book_reservations (document_id, reserved_at desc);

create table if not exists public.training_runs (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid references public.training_book_reservations(id) on delete set null,
  document_id uuid references public.documents(id) on delete set null,
  model_version text not null,
  base_model text,
  dataset_sha256 text not null,
  train_lines integer not null default 0,
  validation_lines integer not null default 0,
  test_lines integer not null default 0,
  page_count integer not null default 0,
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed')),
  parameters jsonb not null default '{}'::jsonb,
  test_metrics jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  error text
);
create index if not exists training_runs_document_started_idx
  on public.training_runs (document_id, started_at desc);

alter table public.line_validation_events enable row level security;
alter table public.line_revision_history enable row level security;
alter table public.training_book_reservations enable row level security;
alter table public.training_runs enable row level security;
revoke all on public.line_validation_events, public.line_revision_history,
  public.training_book_reservations, public.training_runs
  from public, anon, authenticated;
grant select, insert on public.line_validation_events, public.line_revision_history to service_role;
grant select, insert, update on public.training_book_reservations, public.training_runs to service_role;
grant usage, select on sequence public.line_validation_events_id_seq,
  public.line_revision_history_id_seq to service_role;

create or replace function public.enforce_line_verification_evidence()
returns trigger language plpgsql set search_path = '' as $$
declare
  current_transcription uuid;
  confirmer_count integer;
begin
  if new.is_verified and (tg_op = 'INSERT' or (tg_op = 'UPDATE' and not old.is_verified)) then
    select t.id into current_transcription
    from public.line_transcriptions t
    where t.line_id = new.id and t.is_current
      and nullif(trim(t.text), '') is not null
    order by t.created_at desc limit 1;
    if current_transcription is null then
      raise exception 'Uma linha precisa de transcrição humana antes da validação.';
    end if;
    select count(distinct e.user_id) into confirmer_count
    from public.line_validation_events e
    where e.line_id = new.id and e.transcription_id = current_transcription
      and e.decision = 'confirmed' and e.user_id is not null;
    if new.is_ambiguous and confirmer_count < 2 then
      raise exception 'Uma linha ambígua exige confirmações de duas pessoas diferentes.';
    elsif not new.is_ambiguous and confirmer_count < 1 then
      raise exception 'A linha precisa de confirmação de um usuário autenticado.';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists lines_verification_evidence on public.lines;
create trigger lines_verification_evidence
  before insert or update of is_verified on public.lines
  for each row execute function public.enforce_line_verification_evidence();

create or replace function public.prevent_verified_line_overwrite()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.is_verified and new.is_verified and
     (new.polygon is distinct from old.polygon or new.baseline is distinct from old.baseline) then
    raise exception 'A geometria validada deve ser arquivada como versão antes de editar.';
  end if;
  return new;
end;
$$;
drop trigger if exists lines_verified_geometry_version on public.lines;
create trigger lines_verified_geometry_version before update on public.lines
  for each row execute function public.prevent_verified_line_overwrite();

create or replace function public.prevent_verified_transcription_overwrite()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.is_current and old.is_verified and new.is_current and
     (new.text is distinct from old.text or new.source is distinct from old.source
      or new.prediction_action is distinct from old.prediction_action) then
    raise exception 'A transcrição validada deve ser arquivada como nova versão antes de editar.';
  end if;
  return new;
end;
$$;
drop trigger if exists line_transcriptions_verified_version on public.line_transcriptions;
create trigger line_transcriptions_verified_version before update on public.line_transcriptions
  for each row execute function public.prevent_verified_transcription_overwrite();

-- O conjunto oficial do fine-tuning só aceita a versão humana corrente
-- validada com o quórum exigido para a linha.
drop view if exists public.v_training_lines;
create view public.v_training_lines with (security_invoker = true) as
select
  l.id, fc.image_id as page_id, i.storage_bucket, i.storage_path,
  i.original_filename, i.document_id, rec.id as record_id,
  rec.scribe_id as record_scribe_id, l.polygon, l.baseline,
  t.text as corrected_text, t.ai_text, t.confidence, t.model_name,
  t.source as transcription_source, r.region_type, l.line_type,
  l.is_verified, l.is_ambiguous
from public.lines l
join public.line_transcriptions t on t.line_id = l.id and t.is_current
join public.regions r on r.id = l.region_id
join public.face_captures fc on fc.id = r.capture_id
join public.images i on i.id = fc.image_id
left join public.records rec on rec.id = r.record_id
where l.is_verified and t.is_verified and t.source = 'human'
  and nullif(trim(t.text), '') is not null
  and (select count(distinct e.user_id)
       from public.line_validation_events e
       where e.line_id = l.id and e.transcription_id = t.id
         and e.decision = 'confirmed' and e.user_id is not null
         )
      >= case when l.is_ambiguous then 2 else 1 end;
revoke all on public.v_training_lines from public, anon, authenticated;
grant select on public.v_training_lines to service_role;

