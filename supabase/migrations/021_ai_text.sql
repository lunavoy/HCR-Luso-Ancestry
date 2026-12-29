alter table public.line_transcriptions
  add column if not exists ai_text text;

comment on column public.line_transcriptions.ai_text is
  'Texto original da IA antes da primeira correção humana — base do CER/WER do dashboard.';
