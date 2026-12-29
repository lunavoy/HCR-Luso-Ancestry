begin;
create table public.region_continuations (
 source_id uuid primary key references public.regions(id) on delete cascade,
 target_id uuid not null unique references public.regions(id) on delete cascade,
 changed_by uuid references auth.users(id) on delete set null,
 changed_at timestamptz not null default now(),
 check(source_id <> target_id)
);
-- Preserve only explicit legacy links; no inference by page position or containment.
insert into public.region_continuations(source_id,target_id)
select continues_region_id,id from public.regions where continues_region_id is not null;
-- Abort instead of migrating ambiguous or cyclic legacy chains silently.
do $$ begin
 if exists(select 1 from public.region_continuations e
 join public.regions a on a.id=e.source_id join public.regions b on b.id=e.target_id
 join public.face_captures ca on ca.id=a.capture_id join public.face_captures cb on cb.id=b.capture_id
 join public.images ia on ia.id=ca.image_id join public.images ib on ib.id=cb.image_id
 where ia.document_id is distinct from ib.document_id or a.region_type is distinct from b.region_type or (a.record_id is not null and b.record_id is not null and a.record_id<>b.record_id)) then raise exception 'Resolva vínculos legados incompatíveis antes da migração 043'; end if;
 if exists(with recursive chains(root,id,path,cycle) as (
  select source_id,target_id,array[source_id,target_id],source_id=target_id from public.region_continuations
  union all select c.root,e.target_id,c.path||e.target_id,e.target_id=any(c.path) from chains c join public.region_continuations e on e.source_id=c.id where not c.cycle
 ) select 1 from chains where cycle) then raise exception 'Resolva os ciclos legados de continuidade antes da migração 043'; end if;
end $$;
create table public.region_review_steps (
 region_id uuid primary key references public.regions(id) on delete cascade,
 snapshot jsonb not null,
 previous_status text not null check(previous_status in ('start','linked','pending')),
 next_status text not null check(next_status in ('end','linked','pending')),
 reviewed_by uuid references auth.users(id) on delete set null,
 reviewed_at timestamptz,
 updated_at timestamptz not null default now()
);
create table public.region_review_history (
 id bigint generated always as identity primary key,
 region_id uuid not null references public.regions(id) on delete cascade,
 actor uuid references auth.users(id) on delete set null,
 confirmed boolean not null,
 payload jsonb not null,
 created_at timestamptz not null default now()
);
create index region_review_history_region_idx on public.region_review_history(region_id,id);
alter table public.region_review_history enable row level security;
revoke all on public.region_review_history from public,anon,authenticated;
grant select on public.region_review_history to service_role;
create index region_review_steps_user_idx on public.region_review_steps(reviewed_by);
alter table public.region_continuations enable row level security;
alter table public.region_review_steps enable row level security;
revoke all on public.region_continuations,public.region_review_steps from public,anon,authenticated;
grant select on public.region_continuations,public.region_review_steps to service_role;

create or replace function public.save_region_review(p_region uuid,p_snapshot jsonb,p_previous text,p_next text,p_previous_id uuid,p_next_id uuid,p_confirm boolean,p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_row public.regions; v_doc uuid; v_target public.regions; v_id uuid; v_other_doc uuid; v_old_prev uuid; v_old_next uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(8743043);
 select * into v_row from public.regions where id=p_region for update;
 if not found then raise exception 'Área não encontrada'; end if;
 if jsonb_build_object('id',v_row.id,'polygon',v_row.polygon,'region_type',v_row.region_type,'record_id',v_row.record_id,'parent_id',v_row.parent_id) is distinct from p_snapshot then raise exception 'A área mudou. Recarregue antes de confirmar.'; end if;
 if p_previous not in ('start','linked','pending') or p_next not in ('end','linked','pending') then raise exception 'Escolha início e fim'; end if;
 if (p_previous='linked') <> (p_previous_id is not null) or (p_next='linked') <> (p_next_id is not null) then raise exception 'Escolha a outra parte ou salve como pendente'; end if;
 if p_confirm and (p_previous='pending' or p_next='pending' or coalesce(v_row.region_type,'') in ('','unclassified','other')) then raise exception 'Classifique e resolva a continuidade antes de confirmar'; end if;
 select i.document_id into v_doc from public.face_captures c join public.images i on i.id=c.image_id where c.id=v_row.capture_id;
 foreach v_id in array array[p_previous_id,p_next_id] loop
  if v_id is null then continue; end if;
  select * into v_target from public.regions where id=v_id for update;
  if not found or v_id=p_region then raise exception 'Parte de continuação inválida'; end if;
  select i.document_id into v_other_doc from public.face_captures c join public.images i on i.id=c.image_id where c.id=v_target.capture_id;
  if v_other_doc is distinct from v_doc then raise exception 'As partes precisam pertencer ao mesmo livro'; end if;
  if v_target.region_type is distinct from v_row.region_type then raise exception 'Escolha partes do mesmo tipo'; end if;
  if v_row.record_id is not null and v_target.record_id is not null and v_row.record_id<>v_target.record_id then raise exception 'As partes estão associadas a registros diferentes'; end if;
 end loop;
 select source_id into v_old_prev from public.region_continuations where target_id=p_region;
 select target_id into v_old_next from public.region_continuations where source_id=p_region;
 -- Never replace another area's existing branch implicitly.
 if exists(select 1 from public.region_continuations where source_id=p_previous_id and target_id<>p_region) or exists(select 1 from public.region_continuations where target_id=p_next_id and source_id<>p_region) then raise exception 'Essa parte já está ligada a outra área. Revise o vínculo existente primeiro.'; end if;
 update public.regions set continues_region_id=null where id=p_region or continues_region_id=p_region;
 delete from public.region_continuations where source_id=p_region or target_id=p_region;
 if p_previous_id is not null then insert into public.region_continuations(source_id,target_id,changed_by) values(p_previous_id,p_region,p_actor); end if;
 if p_next_id is not null then insert into public.region_continuations(source_id,target_id,changed_by) values(p_region,p_next_id,p_actor); end if;
 if exists(with recursive chain(id,path,cycle) as (
  select p_region,array[p_region],false union all
  select e.target_id,c.path||e.target_id,e.target_id=any(c.path) from chain c join public.region_continuations e on e.source_id=c.id where not c.cycle
 ) select 1 from chain where cycle) then raise exception 'A continuidade não pode formar um ciclo'; end if;
 if v_old_prev is distinct from p_previous_id then update public.region_review_steps set reviewed_at=null where region_id in (v_old_prev,p_previous_id); end if;
 if v_old_next is distinct from p_next_id then update public.region_review_steps set reviewed_at=null where region_id in (v_old_next,p_next_id); end if;
 insert into public.region_review_steps(region_id,snapshot,previous_status,next_status,reviewed_by,reviewed_at)
 values(p_region,p_snapshot,p_previous,p_next,p_actor,case when p_confirm then now() else null end)
 on conflict(region_id) do update set snapshot=excluded.snapshot,previous_status=excluded.previous_status,next_status=excluded.next_status,reviewed_by=excluded.reviewed_by,reviewed_at=case when p_confirm then excluded.reviewed_at when public.region_review_steps.snapshot=excluded.snapshot and public.region_review_steps.previous_status=excluded.previous_status and public.region_review_steps.next_status=excluded.next_status and v_old_prev is not distinct from p_previous_id and v_old_next is not distinct from p_next_id then public.region_review_steps.reviewed_at else null end,updated_at=now();
 insert into public.region_review_history(region_id,actor,confirmed,payload) values(p_region,p_actor,p_confirm,jsonb_build_object('snapshot',p_snapshot,'previous_status',p_previous,'next_status',p_next,'previous_id',p_previous_id,'next_id',p_next_id));
end $$;
revoke all on function public.save_region_review(uuid,jsonb,text,text,uuid,uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.save_region_review(uuid,jsonb,text,text,uuid,uuid,boolean,uuid) to service_role;
commit;
