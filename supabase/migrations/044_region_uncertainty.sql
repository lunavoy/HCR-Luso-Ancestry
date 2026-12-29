begin;
alter table public.region_review_steps add column if not exists uncertain boolean not null default false;
create or replace function public.save_region_decision(p_region uuid,p_snapshot jsonb,p_previous text,p_next text,p_previous_id uuid,p_next_id uuid,p_confirm boolean,p_actor uuid,p_uncertain boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_confirm and p_uncertain then raise exception 'Uma área incerta não pode ser confirmada'; end if;
 perform public.save_region_review(p_region,p_snapshot,p_previous,p_next,p_previous_id,p_next_id,p_confirm,p_actor);
 update public.region_review_steps set uncertain=p_uncertain where region_id=p_region;
 update public.region_review_history set payload=payload||jsonb_build_object('uncertain',p_uncertain)
 where id=(select max(id) from public.region_review_history where region_id=p_region);
end $$;
revoke all on function public.save_region_decision(uuid,jsonb,text,text,uuid,uuid,boolean,uuid,boolean) from public,anon,authenticated;
grant execute on function public.save_region_decision(uuid,jsonb,text,text,uuid,uuid,boolean,uuid,boolean) to service_role;
commit;
