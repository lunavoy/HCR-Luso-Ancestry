# IMP-03 — Metadados (obrigatórios, opcionais e de origem)

**Revisão:** 18/11/2026 — auditoria e correções.
**Estado:** objetivo funcional implementado e revisado; suíte automatizada aprovada. Validação integral no navegador e gravação real no Supabase não realizadas nesta revisão.

## 1. Escopo

Definir, validar, persistir e exibir os metadados de um livro e das suas imagens: obrigatórios para associar imagens (título, paróquia, concelho, distrito, período e tipo de livro), opcionais de preenchimento livre (número do livro, estado de conservação, notas) e de origem (URL de origem e entidade detentora do acervo na ficha de cada imagem).

## 2. Metadados obrigatórios

| Campo | Livro DIGITARQ (`documents.metadata`) | Livro manual (herda da coleção) |
|---|---|---|
| título | `documents.title` | `documents.title` |
| paróquia / concelho / distrito | `metadata.parish/municipality/district` ou `metadata.place_id → places` | `collections.parish/municipality/district` ou `collections.place_id → places` |
| período | `metadata.start_year/end_year` (ou datas da fonte) | `collections.start_date/end_date` |
| tipo de livro | `metadata.record_type` | `collections.book_type` |

Os metadados do livro têm precedência. A localização é herdada da coleção como um conjunto somente quando o livro não define localização própria, evitando combinar paróquias e concelhos distintos. `place_id` resolve
os nomes através dos ancestrais em `places` (`places.place_location`). Um só
limite de período é suficiente. Anos fora de 1–9999, texto inválido, datas impossíveis e intervalos invertidos bloqueiam a associação. Um limite explícito do livro não é completado com uma data conflitante da fonte ou da coleção.

## 3. Metadados opcionais do livro

| Campo | Origem | Persistência |
|---|---|---|
| Número do livro | formulário de confirmação (`book_number`) | `documents.metadata->>'book_number'` |
| Unidade arquivística | `unit_code` do pedido ou do código de referência | `documents.unit_code` |
| Estado de conservação | formulário ou `conservationState` do DIGITARQ | `documents.metadata->>'conservation_state'` |
| Notas / proveniência | formulário (`notes`) | `documents.metadata->>'notes'` |
| Detentor | `holder` do documento DIGITARQ | `documents.metadata->>'holder'` |

`unit_code` aceita sobreposição manual (`payload.unit_code` tem prioridade
sobre o segmento do código de referência). `conservation_state` usa o valor
do utilizador e, na ausência, o devolvido pelo provedor.

O cadastro manual em `CollectionDetailPage` também aceita número, conservação, notas, detentor e unidade. A API `DocumentCreate` persiste esses valores nos mesmos campos usados pela importação remota.

Interface: `UrlImportPage` oferece os campos opcionais «Número do livro» e
«Estado de conservação»; `DocumentDetailPage` exibe uma linha de metadados
(Nº do livro, unidade, conservação, detentor) e as notas em bloco próprio,
apenas quando preenchidos.

## 4. Metadados de origem por imagem

| Campo | Persistência | Observação |
|---|---|---|
| URL de origem | `images.source_url` (já existia) | URL canónica de disseminação DIGITARQ |
| Entidade detentora | `documents.metadata->>'holder'` | Ex.: «Arquivo Distrital de Vila Real»; nível do livro, não da imagem |

Nenhuma migração é necessária para origem: ambos os campos já existiam.
`Document.holder` é mapeado em `dataService`; `PageMetadata` (separador
«Página» do leitor) mostra **URL de origem** (ligação) e **Entidade
detentora**, recebendo o documento via `ViewerPage`.

## 5. Implementação (obrigatórios)

| Componente | Código |
|---|---|
| Avaliação | `pages.document_missing_metadata` — devolve os rótulos em falta na ordem da especificação |
| Contexto | `pages.document_metadata_context` — livro + coleção + localização derivada de `place_id` |
| Barreira | `pages.require_document_metadata` — 422 «Campos obrigatórios em falta: …» antes de qualquer escrita |
| Upload legado | `POST /api/pages/import` valida antes de ler o ficheiro |
| Importação local | `POST /api/pages/import-local` valida o livro antes de registar imagens |
| Importação por URL | `POST /api/imports/confirm` já validava; `resolve` devolve `missing_required` |
| Pré-checagem | `GET /api/documents/{id}/missing-required` lista os campos em falta |
| Interface | `ImportPage` mostra o aviso e desativa a importação; `UrlImportPage` já listava «Faltam: …» |

## 6. Edição e recuperação de metadados

A ficha do livro oferece **Editar metadados do livro** aos administradores. O formulário permite completar obrigatórios e corrigir opcionais, por meio de `PUT /api/documents/{id}/metadata`. A edição valida todos os campos obrigatórios antes de escrever e preserva metadados desconhecidos, identidade, coleção, imagens e anotações.

Mudança textual da localização remove o `place_id` anterior para não manter um vínculo incompatível; não altera o lugar cadastrado nem a curadoria do fundo arquivístico. A edição textual manual não equivale à curadoria de Places.

Quando `updated_at` está disponível, a atualização exige a versão lida e devolve 409 em caso de alteração concorrente. Atualizar a página permite rever a versão atual antes de reenviar. A rota usa o controle de acesso do workspace e rejeita chamadas sem autenticação.

A pré-checagem de importação mantém o botão desativado durante a consulta ou em caso de erro de rede. A validação no servidor continua obrigatória, mesmo se o cliente tentar contorná-la.

## 7. Verificação

```powershell
.venv\Scripts\python.exe -m pytest tests -q          # 134 testes aprovados
cd app\frontend; npx tsc -b; npx vite build          # typecheck e build aprovados
```

`tests/test_imp03_metadata.py` e `tests/test_image_cache_backend.py` cobrem:
ordem dos campos em falta, herança da coleção, precedência do livro, um só
limite de período, `place_location` (freguesia vs. não freguesia), 422 sem
escrita e o endpoint de pré-checagem.

`tests/test_import_conformity.py` cobre: persistência de `book_number`,
`conservation_state`, `unit_code` e fallback de conservação para o provedor.

## 8. Auditoria, gargalos e limites

### Correções realizadas

- Validação de período agora rejeita valores inválidos, datas impossíveis e intervalo invertido; mantém suporte a um único limite.
- Herança geográfica não mistura localização explícita do livro com outra da coleção.
- Cadastro manual passou a receber os opcionais previstos no escopo.
- Edição de metadados disponível na ficha do livro; não exige nova importação ou edição direta do banco.
- Campos obrigatórios e opcionais são exibidos na ficha do livro; origem e detentor permanecem na ficha da imagem.
- Erro da pré-checagem não libera o botão de importação.
- Testes acrescentados para período, geografia, persistência manual, preservação de metadados desconhecidos, recusa sem escrita e autenticação.

### Resultados e alcance

A suíte anterior foi reproduzida com 123 aprovações. Após as correções, **134 testes passaram**. `tsc -b` e `vite build` também passaram. Permanece aviso de depreciação do TestClient/HTTPX e aviso de chunks acima de 500 kB.

Os testes de persistência usam cliente simulado e verificam os dados enviados às operações de banco. Não foram feitas escritas no acervo durante esta revisão. Não houve nova migração: os campos adicionais usam `documents.metadata` e colunas existentes. A validação de uso completo no navegador permanece sem execução; este documento não a apresenta como aprovada.

### Gargalos e limites operacionais

- A consulta de obrigatórios busca livro, coleção e, quando necessário, Places e seus ancestrais. São viagens REST sequenciais; a latência depende do Supabase. A validação é feita por pedido de importação, não por imagem. Não foi realizado ensaio de carga.
- A pré-checagem no cliente e a barreira no servidor fazem consultas independentes para impedir que mudanças recentes sejam ignoradas. Falha de rede exige recarregar a página.
- O controle de edição concorrente depende de `updated_at` e de sua atualização pelo esquema existente. Se a coluna não estiver disponível, não há essa proteção adicional.
- Não há reconhecimento automático de erros históricos nos nomes digitados. A edição manual pode desvincular Places; a curadoria geográfica vinculada deve continuar no fluxo apropriado.
- Imagens locais podem não ter URL de origem; a ficha exibe “—”. Detentor é herdado do livro quando informado, sem inventar uma instituição.
- O formulário exige ao menos um limite do período; datas desconhecidas continuam impedindo associação de novas imagens conforme o critério de obrigatórios.
