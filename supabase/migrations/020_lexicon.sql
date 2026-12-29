-- Léxico do domínio + sugestões de rescoring pós-OCR.
-- O léxico restringe o que o HTR pode "reconhecer"; as sugestões guardam
-- o par (saída bruta do Kraken × proposta do léxico) para auditoria.

create table if not exists public.lexicon_terms (
  id uuid primary key default gen_random_uuid(),
  term text not null,
  display_form text,
  kind text not null default 'word',
  source text not null,
  source_id uuid,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists lexicon_terms_term_idx
  on public.lexicon_terms (lower(term));

create table if not exists public.transcription_suggestions (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references public.lines(id) on delete cascade,
  original_text text not null,
  suggested_text text,
  tokens jsonb not null default '[]',
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected','auto_applied')),
  created_at timestamptz not null default now()
);

create index if not exists transcription_suggestions_line_idx
  on public.transcription_suggestions (line_id);
create index if not exists transcription_suggestions_status_idx
  on public.transcription_suggestions (status);
