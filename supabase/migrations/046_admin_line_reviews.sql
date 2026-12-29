begin;

create table public.admin_line_reviews (
    transcription_id uuid primary key,
    change_id bigint not null references public.workspace_changes(id),
    line_id uuid not null,
    contributor_id uuid not null,
    reviewer_id uuid not null,
    submitted_text text not null,
    reviewed_text text not null,
    reviewed_at timestamptz not null default now(),
    unique (change_id, line_id),
    check (contributor_id <> reviewer_id)
);
create index admin_line_reviews_contributor_idx on public.admin_line_reviews (contributor_id);
alter table public.admin_line_reviews enable row level security;
revoke all on public.admin_line_reviews from public, anon, authenticated;
grant select, insert on public.admin_line_reviews to service_role;

create function public.review_workspace_line(
    p_contributor uuid, p_reviewer uuid, p_change bigint, p_line uuid, p_text text
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
    audit public.workspace_changes%rowtype;
    contribution jsonb;
    current_line public.lines%rowtype;
    original public.line_transcriptions%rowtype;
    version_id uuid;
    confirmed boolean;
begin
    select * into audit from public.workspace_changes
    where id = p_change and user_id = p_contributor;
    if not found or p_contributor = p_reviewer then
        raise sqlstate 'PT404' using message = 'Contribuição não encontrada.';
    end if;
    select item into contribution from jsonb_array_elements(audit.changes) as item
    where item->>'id' = p_line::text and item->'after'->>'type' = 'line'
      and nullif(btrim(item->'after'->>'corrected_text'), '') is not null
      and (item->'before'->>'corrected_text') is distinct from (item->'after'->>'corrected_text');
    if not found or nullif(btrim(p_text), '') is null then
        raise sqlstate 'PT422' using message = 'Escolha uma correção de transcrição e informe a leitura revisada.';
    end if;

    select l.* into current_line
    from public.lines l join public.regions r on r.id = l.region_id
    join public.face_captures c on c.id = r.capture_id
    where l.id = p_line and c.image_id = audit.page_id
    for update of l;
    if not found then
        raise sqlstate 'PT409' using message = 'Esta linha não está mais na página.';
    end if;
    if exists (select 1 from public.admin_line_reviews where change_id = p_change and line_id = p_line) then
        raise sqlstate 'PT409' using message = 'Esta contribuição já foi revisada.';
    end if;
    select * into original from public.line_transcriptions
    where line_id = p_line and is_current for update;
    if not found or original.created_by is distinct from p_contributor
        or original.source <> 'human' or original.created_at > audit.created_at
        or original.text is distinct from (contribution->'after'->>'corrected_text') then
        raise sqlstate 'PT409' using message = 'A transcrição atual mudou. Abra a página para conferir a versão mais recente.';
    end if;

    insert into public.admin_line_reviews (
        transcription_id, change_id, line_id, contributor_id, reviewer_id, submitted_text, reviewed_text
    ) values (original.id, p_change, p_line, p_contributor, p_reviewer, original.text, p_text);

    version_id := original.id;
    if p_text <> original.text then
        insert into public.line_revision_history (
            page_id, line_id, revision_no, polygon, baseline, transcription_snapshot, changed_by
        ) select audit.page_id, p_line, coalesce(max(revision_no), 0) + 1,
            current_line.polygon, current_line.baseline, to_jsonb(original), p_reviewer
          from public.line_revision_history where line_id = p_line;
        update public.lines set is_verified = false, verified_by = null, verified_at = null where id = p_line;
        update public.line_transcriptions set is_current = false where id = original.id;
        insert into public.line_transcriptions (
            line_id, text, source, model_name, confidence, is_current, created_by, ai_text, prediction_action
        ) values (p_line, p_text, 'human', original.model_name, original.confidence, true, p_reviewer,
            original.ai_text, case when original.ai_text is null then null
                when original.ai_text = p_text then 'accepted' else 'edited' end)
        returning id into version_id;
    end if;

    insert into public.line_validation_events (page_id, line_id, transcription_id, user_id, decision)
    values (audit.page_id, p_line, version_id, p_reviewer, 'confirmed')
    on conflict (transcription_id, user_id, decision) do nothing;

    select count(distinct user_id) >= case when current_line.is_ambiguous then 2 else 1 end
    into confirmed
    from public.line_validation_events where transcription_id = version_id and decision = 'confirmed';
    if confirmed then
        update public.lines set is_verified = true, verified_by = p_reviewer, verified_at = now() where id = p_line;
        update public.line_transcriptions set is_verified = true where id = version_id;
    end if;
end;
$$;
revoke all on function public.review_workspace_line(uuid, uuid, bigint, uuid, text) from public, anon, authenticated;
grant execute on function public.review_workspace_line(uuid, uuid, bigint, uuid, text) to service_role;

create function public.workspace_line_review_quality(p_contributor uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object(
        'reviewed', count(*),
        'accepted', count(*) filter (where submitted_text = reviewed_text)
    )
    from public.admin_line_reviews where contributor_id = p_contributor;
$$;
revoke all on function public.workspace_line_review_quality(uuid) from public, anon, authenticated;
grant execute on function public.workspace_line_review_quality(uuid) to service_role;

commit;
