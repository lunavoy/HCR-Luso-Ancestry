-- RNF-03 / desempenho: eventos de etapa lidos já filtrados no banco.
--
-- GET /api/segmentation/documents/{id} dava 500 ("canceling statement due to
-- statement timeout", 57014) com duas ou três cargas simultâneas.
-- events_for_pages() (app/backend/app/core/contribution_rules.py) lia as
-- linhas inteiras de workspace_changes, e cada linha gravada pelo editor traz
-- as anotações completas antes/depois de cada alteração (chaves before, after e
-- geometry_before), além de eventos de outros tipos. No livro de teste
-- (a1cc6323…, 7048 itens, 17 páginas) eram 9,8 MB de JSON por carga, dos
-- quais o backend usava ~1,1 MB. Medido no banco: ~190 ms só para serializar
-- a resposta, por carga, e muito mais com várias ao mesmo tempo.
--
-- Esta função devolve, por linha, só os eventos do tipo pedido e sem essas
-- chaves pesadas. A paginação é por chave (p_after_id = último id recebido),
-- não por offset, e as páginas do livro vão todas no corpo do POST (sem o
-- limite de 100 por URL).
--
-- Índices: workspace_changes_page_order_idx (page_id, id), da migration 059,
-- já atende ao filtro por página e à ordem por id; não é preciso outro.
-- O filtro por tipo (@>) custa ~10 ms no livro de teste e fica sem índice.
--
-- O backend volta à leitura direta da tabela (com paginação por chave)
-- enquanto esta migração não for aplicada.

create or replace function public.workspace_events(
    p_page_ids uuid[],
    p_kind text,
    p_user_id uuid default null,
    p_after_id bigint default 0,
    p_limit integer default 500
)
returns table (
    id bigint,
    user_id uuid,
    page_id uuid,
    created_at timestamptz,
    changes jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
    select w.id,
           w.user_id,
           w.page_id,
           w.created_at,
           (select jsonb_agg(ev.value - array['before', 'after', 'geometry_before'] order by ev.n)
              from jsonb_array_elements(w.changes) with ordinality as ev(value, n)
             where ev.value->>'kind' = p_kind) as changes
      from public.workspace_changes as w
     where w.page_id = any(p_page_ids)
       and w.changes @> jsonb_build_array(jsonb_build_object('kind', p_kind))
       and (p_user_id is null or w.user_id = p_user_id)
       and w.id > coalesce(p_after_id, 0)
     order by w.id
     limit least(greatest(coalesce(p_limit, 500), 1), 1000)
$$;

revoke all on function public.workspace_events(uuid[], text, uuid, bigint, integer) from public, anon, authenticated;
grant execute on function public.workspace_events(uuid[], text, uuid, bigint, integer) to service_role;

comment on function public.workspace_events(uuid[], text, uuid, bigint, integer) is
  'Eventos de etapa (segmentation, reading, context, curation) das páginas, sem before/after/geometry_before. Paginação por chave: p_after_id = último id.';

notify pgrst, 'reload schema';
