-- ORG-03: estado editorial da página com trilha de auditoria.
-- `images.status` continua representando processamento técnico da imagem.
alter table public.images
  add column if not exists workflow_status text not null default 'pending',
  add column if not exists workflow_updated_by uuid references auth.users(id) on delete set null,
  add column if not exists workflow_updated_at timestamptz;

alter table public.images drop constraint if exists images_workflow_status_check;
alter table public.images add constraint images_workflow_status_check
  check (workflow_status in ('pending', 'in_progress', 'completed'));

create table if not exists public.image_workflow_history (
  id bigint generated always as identity primary key,
  image_id uuid not null references public.images(id) on delete cascade,
  previous_status text,
  new_status text not null check (new_status in ('pending', 'in_progress', 'completed')),
  changed_by uuid not null references auth.users(id),
  changed_at timestamptz not null default now()
);

create index if not exists image_workflow_history_image_changed_idx
  on public.image_workflow_history (image_id, changed_at desc);

alter table public.image_workflow_history enable row level security;
revoke all on public.image_workflow_history from anon, authenticated;
grant select, insert on public.image_workflow_history to service_role;
grant usage, select on sequence public.image_workflow_history_id_seq to service_role;

create or replace function public.audit_image_workflow_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.workflow_status is distinct from old.workflow_status then
    if new.workflow_updated_by is null then
      raise exception 'A alteração do estado da página exige um usuário.';
    end if;
    new.workflow_updated_at := clock_timestamp();
    insert into public.image_workflow_history
      (image_id, previous_status, new_status, changed_by, changed_at)
    values
      (new.id, old.workflow_status, new.workflow_status,
       new.workflow_updated_by, new.workflow_updated_at);
  end if;
  return new;
end;
$$;

drop trigger if exists images_workflow_status_audit on public.images;
create trigger images_workflow_status_audit
  before update of workflow_status on public.images
  for each row execute function public.audit_image_workflow_status();

