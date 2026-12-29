-- Reparação: transcription_suggestions no remoto está sem suggested_text/status
-- (a tabela foi recriada sem as colunas da migração 020). Colunas aditivas e
-- seguras: suggested_text fica NULL nas linhas antigas e status assume 'pending'.
begin;

alter table public.transcription_suggestions
  add column if not exists suggested_text text,
  add column if not exists status text not null default 'pending';

-- A constraint original da 020 (status in pending/accepted/rejected/auto_applied)
-- é recriada apenas se ainda não existir.
do $$
declare c text;
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.transcription_suggestions'::regclass
      and contype = 'c' and pg_get_constraintdef(oid) like '%status%'
  ) then
    alter table public.transcription_suggestions
      add constraint transcription_suggestions_status_check
      check (status in ('pending','accepted','rejected','auto_applied'));
  end if;
end $$;

create index if not exists transcription_suggestions_status_idx
  on public.transcription_suggestions (status);

notify pgrst, 'reload schema';
commit;
