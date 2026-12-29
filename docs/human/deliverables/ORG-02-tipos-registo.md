# ORG-02 — Tipos de registo

**Revisão:** 19/11/2026  
**Estado:** implementado no frontend/backend; a integridade completa no banco
depende da aplicação manual da migration 037.

## Critério de aceite

A aplicação distingue batismos, casamentos e óbitos e cada livro pertence a
exatamente um tipo.

## Implementação

- O tipo da coleção determina o tipo de cada livro nela contido.
- O formulário de novo livro exibe o tipo herdado da coleção em modo somente
  leitura; não permite criar um livro de categoria diferente.
- O backend valida o tipo da coleção na criação/edição e valida o tipo do livro
  contra a coleção antes de salvar metadados.
- Os aliases `baptism`, `marriage` e `death` são normalizados para
  `batismo`, `casamento` e `obito`. A diferença de idioma não conta como
  divergência semântica.
- Migration 037 normaliza registros legados equivalentes, força o tipo do livro
  a acompanhar a coleção e impede trocar o tipo de uma coleção que já possua
  livros. Para reclassificação de acervo existente, deve-se primeiro definir
  uma operação administrativa explícita, em vez de alterar silenciosamente a
  coleção inteira.

## Dados e validação

- `collections.book_type` aceita apenas `batismo`, `casamento`, `obito`.
- `documents.metadata.record_type` é preenchido a partir de
  `collections.book_type`.
- Trigger `enforce_document_collection_type` rejeita discordância verdadeira.
- Trigger `prevent_collection_type_change_with_books` protege livros já
  cadastrados contra troca acidental de categoria.

## Aplicação e verificação

Aplicar automaticamente `supabase/migrations/037_book_record_type_invariant.sql`
por meio do agente responsável e verificar via API, conforme `AGENTS.md`.
Depois verificar livros com `metadata.record_type` igual ao
`book_type` da coleção e testar criação com alias equivalente e com tipo
divergente (esta última deve ser rejeitada).

## Ficheiros

- `supabase/migrations/037_book_record_type_invariant.sql`
- `app/backend/app/api/workspace.py`
- `app/frontend/src/pages/CollectionDetailPage.tsx`

