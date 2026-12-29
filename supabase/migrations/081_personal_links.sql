-- Apenas referências pessoais. Nenhuma cópia do cadastro ou dos assentos.
begin;
create table public.personal_links (
 owner_id uuid not null references auth.users on delete cascade,
 subject_code text references public.family_people(code) on delete cascade,
 subject_id uuid references public.persons(id) on delete cascade,
 relative_code text references public.family_people(code) on delete cascade,
 relative_id uuid references public.persons(id) on delete cascade,
 role text not null check (role in ('mother','father','marriage','identity')),
 check(role <> 'identity' or (subject_code is not null and relative_id is not null)),
 check (num_nonnulls(subject_code,subject_id)=1 and num_nonnulls(relative_code,relative_id)=1),
 check (coalesce(subject_code,subject_id::text) <> coalesce(relative_code,relative_id::text)),
 unique nulls not distinct(owner_id,subject_code,subject_id,relative_code,relative_id,role)
);
alter table public.personal_links enable row level security;
revoke all on public.personal_links from public,anon,authenticated;
grant select,insert,update,delete on public.personal_links to service_role;
create unique index personal_parent on public.personal_links(owner_id,coalesce(subject_code,subject_id::text),role)
 where role <> 'marriage';
commit;
