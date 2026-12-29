# ORG-05 — Metadados da página no ecrã de transcrição

**Revisão:** 19/11/2026  
**Estado:** implementado na aba «Página» do visualizador.

## Critério de aceite

Ao abrir uma página no ecrã de transcrição, a pessoa consulta os metadados da
imagem e a proveniência sem abandonar o ecrã.

## O que é exibido

Na aba «Página» do painel lateral:

- nome do ficheiro, número, dimensões e rotação;
- tamanho dos bytes e data de importação;
- estado técnico de processamento e estado editorial ORG-03;
- URL da fonte, entidade detentora e referência arquivística do livro;
- localização atual dos bytes: armazenamento da aplicação, origem remota ou
  cache temporária do navegador;
- metadados físicos e de conservação, editáveis no mesmo painel.

Links de origem abrem em novo separador. Se não houver origem ou informação de
localização dos bytes, a interface mostra que o valor não foi informado; não
deduz a origem a partir do nome do arquivo.

## Fontes e fronteiras

Os campos vêm da página (`images`) e do livro (`documents`/metadados). A URL
remota aponta à fonte publicada, enquanto `byteLocation` informa onde a cópia
utilizada pelo visualizador está disponível. O cache pode ser removido sem
apagar a identidade documental e as anotações, conforme IMP-02.

## Aplicação e verificação

Conferir páginas importadas localmente, por URL e via cache do navegador; a aba
deve permanecer no visualizador. Conferir também ausência de URL, referência
arquivística ou entidade detentora. O histórico de estado exige migration 036.

## Ficheiros

- `app/frontend/src/components/pages/PageMetadata.tsx`
- `app/frontend/src/pages/ViewerPage.tsx`
- `app/frontend/src/services/dataService.ts`
- `app/frontend/src/types/domain.ts`

