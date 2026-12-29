# ORG-04 — Percentagem concluída do livro

**Revisão:** 19/11/2026  
**Estado:** implementado no cartão do livro; depende da migration 036 para
persistência do novo estado.

## Critério de aceite

O livro apresenta a percentagem de páginas concluídas, calculada a partir do
estado editorial das páginas.

## Implementação

No detalhe da coleção, cada cartão de livro mostra o número de páginas, o total
concluído, a percentagem e uma barra de progresso. O cálculo é
`páginas workflow_status=completed ÷ total de páginas × 100`, arredondado ao
inteiro mais próximo. Não usa a revisão técnica de imagem nem o estado de
anotações como substitutos.

Um livro sem páginas mostra 0% e uma barra sem progresso; não há divisão por
zero. Páginas importadas antes da migration contam como pendentes até serem
marcadas como concluídas.

## Atualização e dados

O workspace carrega as páginas com cada livro. Ao alterar estado no visualizador,
o store local é atualizado com a resposta do backend, e o percentual se atualiza
sem recarregar a aplicação. Após novo carregamento, o valor vem de
`images.workflow_status`.

## Aplicação e verificação

Aplicar migration 036 manualmente. Conferir um livro sem páginas, um com todas
pendentes e um misto/concluído. Verificar que mudar uma página para concluída
altera numerador e percentual e que reverter o estado os recalcula.

## Ficheiros

- `app/frontend/src/pages/CollectionDetailPage.tsx`
- `app/frontend/src/types/domain.ts`
- `app/frontend/src/services/dataService.ts`
- `supabase/migrations/036_page_workflow_status.sql`

