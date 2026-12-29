# STV-02 — Edição e remoção de polígonos

## Objetivo e aceite

Permitir alterar vértices ou remover uma linha segmentada e manter um histórico útil para auditoria.

## Comportamento implementado

Ao salvar, a API compara as anotações recebidas com a versão persistida. Antes de mudar ou remover uma linha previamente validada, grava uma revisão com geometria, linha de base, transcrição associada, número de revisão, autor e data. Uma edição cria uma nova transcrição corrente e desvalida a versão atual; o conteúdo antigo não é sobrescrito.

## Dados

`line_revision_history` guarda o instantâneo da geometria e transcrição. `line_transcriptions` mantém versões e indica a corrente por `is_current`. As alterações gerais da página também passam pelo registo existente `workspace_changes`.

## Acesso

Qualquer usuário autenticado pode editar ou apagar polígonos, inclusive depois de validação; nesse caso a revisão anterior é arquivada primeiro. Não se aplicam níveis de usuário.

## Migração e verificação

Requer `supabase/migrations/038_stv_line_review.sql`, aplicada automaticamente pelo agente responsável e verificada via API, conforme `AGENTS.md`. Verificar alterando vértices e removendo uma linha validada: deve existir revisão anterior com autor/data e a nova geometria deve persistir.
