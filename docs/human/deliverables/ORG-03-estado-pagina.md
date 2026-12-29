# ORG-03 — Estado da página

**Revisão:** 19/11/2026  
**Estado:** implementado no código; habilitação depende da aplicação manual da
migration 036.

## Critério de aceite

Cada página tem um de três estados editoriais — pendente, em andamento ou
concluída — e cada mudança grava o usuário autenticado e o timestamp.

## Implementação

- O visualizador apresenta um seletor de estado na aba «Página».
- `PATCH /api/pages/{page_id}/workflow-status` exige usuário autenticado e
  associa o UUID da sessão à mudança.
- `images.workflow_status`, `workflow_updated_by` e `workflow_updated_at`
  guardam o estado atual. A trigger mantém o timestamp no banco e cria uma
  linha de histórico por transição real.
- `GET /api/pages/{page_id}/workflow-status/history` devolve transições
  recentes com estado anterior/novo, utilizador e data.
- `images.status` mantém o significado técnico de importação/processamento;
  não é reutilizado como estado editorial.
- Páginas legadas começam como `pending`. Não se infere conclusão a partir de
  `reviewed`, anotações ou fase de segmentação.

## Modelo e segurança

Migration `036_page_workflow_status.sql` cria as três colunas e a tabela
`image_workflow_history`, com enumeração restrita de estados e referência a
`auth.users`. A tabela de histórico não é acessível diretamente aos papéis
`anon` e `authenticated`; as gravações/leitura são feitas pelo backend com
credencial de serviço e autenticação aplicada na API.

## Aplicação e verificação

O agente aplica automaticamente a migration 036 e verifica via API, conforme
`AGENTS.md`. Depois mudar estado de uma página com usuário autenticado,
confirmar autor/data no histórico, reabrir a página e
confirmar persistência. Mudanças para o estado já atual não criam transição
duplicada.

## Ficheiros

- `supabase/migrations/036_page_workflow_status.sql`
- `app/backend/app/api/pages.py`
- `app/backend/app/core/auth.py`
- `app/frontend/src/components/pages/PageMetadata.tsx`
- `app/frontend/src/pages/ViewerPage.tsx`
- `app/frontend/src/services/dataService.ts`

