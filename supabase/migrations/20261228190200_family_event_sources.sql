begin;
alter table public.family_page_sources
 drop constraint family_page_sources_event_check,
 add constraint family_page_sources_event_check check(event in ('birth','marriage','death')),
 add column imported_at timestamptz not null default statement_timestamp();
notify pgrst,'reload schema';
commit;
