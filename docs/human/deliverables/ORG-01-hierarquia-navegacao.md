# ORG-01 — Hierarquia de navegação

**Revisão:** 02/12/2026  
**Estado:** concluído para **qualquer nível de conta**: em Livros, «Por local e data» abre a mesma navegação (distrito → concelho → freguesia → tipo → livro → ano → mês). A ficha completa do registro continua do nível Vinho; os demais abrem a página no editor. O ano e o mês usam a data normalizada (`record_content.event_date`, missão da Videira) quando existe.  
**Escopo:** administração territorial e navegação documental até ao registro.

## Critério de aceite

Permitir percorrer distrito → concelho → freguesia → tipo de registro → livro →
ano → mês. Cada nível oferece somente itens com descendentes existentes no
acervo cadastrado. A árvore territorial mantém também a consulta histórica por
ano e as relações administrativas/eclesiásticas registadas.

## Implementação

- `OrganizationPage` mantém o navegador da organização territorial existente,
  inclusive relações com vigência, sucessão e formas documentadas de nomes.
- `DocumentHierarchyBrowser` acrescenta a navegação arquivística. Distrito,
  concelho e freguesia são derivados das coleções que têm livros; tipo e livro
  são derivados dos livros existentes.
- Ao escolher um livro, a API lista seus registros. Os anos e meses disponíveis
  são derivados de `record_content.event_datetime`; não são fabricados a partir
  do intervalo nominal do livro.
- Registros sem data estruturada ficam acessíveis numa lista separada, sem
  atribuição artificial de ano ou mês. Um registro pode abrir a página de
  detalhe e, quando há prévia, abrir a página no visualizador.
- A interface não valida nem corrige a geografia por pontos no mapa. Esse
  cruzamento fica para a entrega de Mapa, conforme decisão do escopo.

## Dados e API

- Coleções: `collections.district`, `municipality`, `parish`, `book_type`.
- Livros: `documents.collection_id`, metadados de período e tipo.
- Datas de atos: `record_content.event_datetime`.
- `GET /api/documents/{id}/records` agora devolve também `event_datetime`.
- Migrations históricas territoriais: `033_organization_hierarchy.sql`,
  `034_correct_valpacos_history.sql` e `035_place_name_variants.sql`.

## Limites

Livros sem registros datados não exibem anos/meses. Eventos com data em formato
que o navegador não reconheça aparecem no grupo sem data estruturada; os
formatos ISO, `AAAA`, `AAAA-MM` e `DD/MM/AAAA` são reconhecidos. A exibição
depende de registros semânticos já existentes.

## Aplicação e verificação

O agente aplica automaticamente as migrations Supabase necessárias e confirma
via API, conforme `AGENTS.md`. Para ORG-01, confirmar que 033–035 estão aplicadas;
a navegação do acervo não consulta a
geometria do mapa. `npx tsc --noEmit` e `npx vite build` verificam compilação;
é necessária validação manual com livro que tenha datas completas, parciais e
ausentes.

## Ficheiros

- `app/frontend/src/pages/OrganizationPage.tsx`
- `app/frontend/src/components/organization/DocumentHierarchyBrowser.tsx`
- `app/backend/app/api/workspace.py`
- `app/frontend/src/services/dataService.ts`
- `app/frontend/src/types/domain.ts`

