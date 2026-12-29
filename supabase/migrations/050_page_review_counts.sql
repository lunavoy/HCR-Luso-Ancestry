-- RNF-03 / desempenho: contagens de revisão por captura calculadas no banco.
--
-- GET /api/contributions e a lista de livros usavam pages_summary(), que
-- baixava todas as linhas, palavras (≈43 mil) e transcrições do acervo só para
-- contá-las (≈7 s). Esta função devolve as mesmas contagens já agregadas.
-- Regras idênticas às de pages_summary() em app/backend/app/api/pages.py:
--   lines_done      = linha verificada OU com transcrição atual humana
--   lines_confirmed = linha verificada E com transcrição atual humana verificada
--   words_done      = palavra de origem humana OU verificada
-- O backend volta ao cálculo antigo enquanto esta migração não for aplicada.

create or replace function public.page_review_counts()
returns table (
    capture_id uuid,
    lines_total bigint,
    lines_done bigint,
    lines_confirmed bigint,
    words_total bigint,
    words_done bigint
)
language sql
stable
security definer
set search_path = public
as $$
    with transcription as (
        select line_id,
               bool_or(is_current and source = 'human') as human,
               bool_or(is_current and is_verified and source = 'human') as confirmed
        from public.line_transcriptions
        group by line_id
    ), word as (
        select line_id,
               count(*) as total,
               count(*) filter (where origin = 'human' or is_verified) as done
        from public.words
        group by line_id
    )
    select r.capture_id,
           count(l.id),
           count(l.id) filter (where l.is_verified or coalesce(t.human, false)),
           count(l.id) filter (where l.is_verified and coalesce(t.confirmed, false)),
           coalesce(sum(w.total), 0)::bigint,
           coalesce(sum(w.done), 0)::bigint
    from public.lines l
    join public.regions r on r.id = l.region_id
    left join transcription t on t.line_id = l.id
    left join word w on w.line_id = l.id
    group by r.capture_id;
$$;

revoke all on function public.page_review_counts() from public, anon, authenticated;
grant execute on function public.page_review_counts() to service_role;
