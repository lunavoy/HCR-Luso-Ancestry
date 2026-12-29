begin;
set local search_path=public,pg_catalog;
alter table events add column time_precision text check(time_precision in ('hour','minute','second')),
 add column time_end time, add column day_part text check(day_part in ('dawn','morning','afternoon','evening','night'));

create or replace function public.write_event_date(eid uuid, detail jsonb, dt date, raw_date text)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare anchor_date date:=coalesce((detail->>'anchor')::date,dt);
begin
 if detail is not null and (jsonb_typeof(detail)<>'object' or
 (detail->>'anchor' is null and coalesce(detail->>'qualifier','on')<>'broad')) then
 raise exception 'Data histórica incompleta' using errcode='23514'; end if;
 update events set event_date=anchor_date,date_text=raw_date,
 date_precision=case when anchor_date is not null then coalesce(detail->>'precision','day') end,
 qualifier=coalesce(detail->>'qualifier','on'),date_end=(detail->>'end')::date,
 end_precision=case when detail->>'end' is not null then coalesce(detail->>'end_precision',detail->>'precision','day') end,
 period_description=detail->>'description',event_time=(detail->>'time')::time,
 time_precision=detail->>'time_precision',time_end=(detail->>'time_end')::time,day_part=detail->>'day_part',
 time_approximate=case when detail->>'time' is not null then (detail->>'time_approximate')::boolean end
 where event_id=eid;
end $$;

-- Reaplicar as precisões documentadas, sem deduzi-las dos zeros do relógio.
do $$
declare rid uuid;
begin
 for rid in select record_id from record_content loop perform sync_record_events(rid); end loop;
end $$;
update events e set time_precision=p.death_date_detail->>'time_precision'
 from persons p where p.id=e.profile_owner and e.event_type_id='death' and e.event_time is not null;
update events set time_precision='hour'
 where time_precision is null and event_time is not null and
 (date_text like 'seis horas da tarde do dia onze%' or date_text like 'seis horas da manh%do dia onze%'
 or date_text like 'seis horas da manh%doa dia onze%' or date_text like 'nasceu nesta freguezia%sete horas do dia onze%');

alter table events add check((event_time is null)=(time_precision is null)),
 add check(day_part is null or (event_time is null and event_date is not null and date_precision='day' and qualifier='on')),
 add check(time_end is null or (event_time is not null and time_end>event_time)),
 add check(event_time<'24:00' and (time_end is null or time_end<'24:00')),
 add check(time_precision<>'hour' or (extract(minute from event_time)=0 and coalesce(extract(minute from time_end),0)=0)),
 add check(time_precision='second' or (extract(second from event_time)=0 and coalesce(extract(second from time_end),0)=0)),
 add check(event_time=date_trunc('second',event_time::interval)::time and
           (time_end is null or time_end=date_trunc('second',time_end::interval)::time));

create view event_chronology with(security_invoker=true) as
 select event_id,event_type_id,qualifier,date_precision,time_precision,time_approximate,day_part,period_description,
 case date_precision when 'year' then to_char(event_date,'YYYY') when 'month' then to_char(event_date,'YYYY-MM')
 when 'day' then to_char(event_date,'YYYY-MM-DD') end as iso_date,
 case end_precision when 'year' then to_char(date_end,'YYYY') when 'month' then to_char(date_end,'YYYY-MM')
 when 'day' then to_char(date_end,'YYYY-MM-DD') end as iso_end,
 case time_precision when 'hour' then to_char(event_time,'HH24') when 'minute' then to_char(event_time,'HH24:MI')
 when 'second' then to_char(event_time,'HH24:MI:SS') end as iso_time,
 case when qualifier in ('on','between','before','after') and event_date is not null then
 daterange(case qualifier when 'before' then null when 'after' then
 (event_date+case date_precision when 'year' then interval '1 year' when 'month' then interval '1 month' else interval '1 day' end)::date
 else event_date end,
 case qualifier when 'after' then null when 'before' then event_date else
 (coalesce(date_end,event_date)+case coalesce(end_precision,date_precision) when 'year' then interval '1 year'
 when 'month' then interval '1 month' else interval '1 day' end)::date end,'[)') end as possible_days
 from events;
revoke all on event_chronology from public,anon,authenticated;
grant select on event_chronology to service_role;
alter table persons add constraint chronological_life check(death_date>=birth_date);
notify pgrst,'reload schema';
commit;
