# Auditoria da aquisição documental

Revisão: 17/11/2026. Resultado detalhado, pendências e testes: [IMP-01](../deliverables/IMP-01-importacao-imagem-url.md). Requisitos futuros: [diretriz](importacao-diretriz.md).

## Estado observado

| Caminho | Implementação |
|---|---|
| Upload | `pages.import_page`: Storage, SHA-256 e fila de segmentação |
| Descoberta remota | `database.digitarq`: JSON documental e lista paginada de imagens |
| Importação remota | `imports.resolve_import` e `confirm_import`, com controle de acesso |
| Proveniência | `archives → archival_funds → archival_series → documents`; país/grupo como colunas |
| Lugar | `archival_funds.place_id → places` e ancestrais administrativos |
| Imagem | `images.source_url`, `external_page_id`, `frame_label`, `storage_path=NULL` |
| Visualização | URL do Storage ou fonte externa, carregada pelo navegador |
| Áreas | `capture_id`, `record_id`, `continues_region_id`, geometria independente |
| Kraken/treino | Dependem de Storage; aquisição remota comum ainda não validada |
| Revisões/cache | Requisitos futuros, não implementação concluída |

## Tratamento das não conformidades

As pendências identificadas foram tratadas: hierarquia de ancestrais, origem canônica das imagens, validação obrigatória de freguesia e datas, troca de sugestão na interface e confirmação transacional (migração 030). A reparação dos fundos PVLP20/PVLP26 (031) foi conferida via API, mantendo IDs e vínculos Places.

A RPC 030 está disponível e rejeita entrada vazia antes de escrever. Foram reexecutados 61 testes Python e seis verificações SQL isoladas, todos aprovados. A inspeção remota não leu o catálogo de índices/permissões nem repetiu a importação autenticada no navegador; veja o IMP-01 para os limites precisos da evidência. As limitações de criação inline, dimensões e Kraken/HTR permanecem fora do escopo por decisão do usuário.

## Compatibilidade e limites

- Preservar documentos, imagens, áreas, linhas, palavras, transcrições e IDs.
- Uma imagem pode conter duas páginas físicas; identidade externa não substitui face nem continuidade documental.
- Não reinterpretar coordenadas nem apagar originais históricos por causa da futura política de cache.
- Revisão de imagem deve manter a referência geométrica das anotações existentes.
- O código próprio experimental descartado foi removido; a cópia de terceiros em `app/escriptorium` permanece intacta e fora do caminho FastAPI auditado.
- Leitura via API confirmou proveniência e imagens remotas existentes. Nesta conferência não houve escrita nem aplicação de migração pelo agente; foram verificados efeitos das migrações já aplicadas. Não houve nova importação autenticada no navegador ou execução real de Kraken/HTR.
