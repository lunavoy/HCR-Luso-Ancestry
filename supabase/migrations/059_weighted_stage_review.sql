-- Etapas e níveis de contribuição (docs/etapas-e-niveis-de-contribuicao.md).
-- O banco passa a aplicar a mesma regra do servidor para validar a linha:
--   * Peso por nível: Videira 2, Cacho 5, Vinho 10 (administração 10).
--   * Validação: soma >= 10 para a mesma linha, a mesma versão e a mesma
--     decisão, com um voto ativo por conta (vale a última decisão da conta).
--   * Voto antigo sem peso gravado vale como Videira (2).
--   * Quem está com dúvida vigente não conta para validar.
-- O histórico de decisões continua só de inserção: em vez de uma linha por
-- (versão, conta, decisão), cada mudança de decisão é um novo evento.
-- Aplicar manualmente no SQL Editor.
begin;

-- 1. Histórico de decisões: uma conta pode confirmar, marcar dúvida e voltar a
--    confirmar a mesma versão. A última decisão é a que vale.
alter table public.line_validation_events
  drop constraint if exists line_validation_events_transcription_id_user_id_decision_key;
create index if not exists line_validation_events_user_line_idx
  on public.line_validation_events (line_id, user_id, created_at desc, id desc);

-- 2. Gatilho: validar exige peso acumulado >= 10 na versão corrente.
create or replace function public.enforce_line_verification_evidence()
returns trigger language plpgsql set search_path = '' as $$
declare
  current_transcription uuid;
  total_weight integer;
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
    select coalesce(sum(latest.weight), 0) into total_weight
    from (
      select distinct on (e.user_id) e.user_id, e.decision, e.transcription_id,
             coalesce(nullif(e.weight, 0), 2) as weight
      from public.line_validation_events e
      where e.line_id = new.id and e.user_id is not null
      order by e.user_id, e.created_at desc, e.id desc
    ) latest
    where latest.decision = 'confirmed' and latest.transcription_id = current_transcription;
    if total_weight < 10 then
      raise exception 'A linha precisa de peso 10 de confirmações na versão atual (Videira 2, Cacho 5, Vinho 10); tem %.', total_weight;
    end if;
  end if;
  return new;
end;
$$;

-- 3. Conjunto oficial de treino: mesma regra ponderada, com a versão exportada.
drop view if exists public.v_training_lines;
create view public.v_training_lines with (security_invoker = true) as
select
  l.id, fc.image_id as page_id, i.storage_bucket, i.storage_path,
  i.original_filename, i.document_id, rec.id as record_id,
  rec.scribe_id as record_scribe_id, l.polygon, l.baseline,
  t.text as corrected_text, t.ai_text, t.confidence, t.model_name,
  t.source as transcription_source, r.region_type, l.line_type,
  l.is_verified, l.is_ambiguous, t.id as transcription_id
from public.lines l
join public.line_transcriptions t on t.line_id = l.id and t.is_current
join public.regions r on r.id = l.region_id
join public.face_captures fc on fc.id = r.capture_id
join public.images i on i.id = fc.image_id
left join public.records rec on rec.id = r.record_id
where l.is_verified and t.is_verified and t.source = 'human'
  and nullif(trim(t.text), '') is not null
  and (select coalesce(sum(latest.weight), 0)
       from (
         select distinct on (e.user_id) e.decision, e.transcription_id,
                coalesce(nullif(e.weight, 0), 2) as weight
         from public.line_validation_events e
         where e.line_id = l.id and e.user_id is not null
         order by e.user_id, e.created_at desc, e.id desc
       ) latest
       where latest.decision = 'confirmed' and latest.transcription_id = t.id) >= 10;
revoke all on public.v_training_lines from public, anon, authenticated;
grant select on public.v_training_lines to service_role;

-- 4. Eventos de etapa (segmentation, reading, context) ficam em
--    workspace_changes; leitura por página em ordem cronológica.
create index if not exists workspace_changes_page_order_idx
  on public.workspace_changes (page_id, id);

comment on table public.line_validation_events is
  'Histórico só de inserção das decisões sobre linhas. Vale a última decisão de cada conta; validação com soma de pesos >= 10 na versão corrente.';

notify pgrst, 'reload schema';
commit;
