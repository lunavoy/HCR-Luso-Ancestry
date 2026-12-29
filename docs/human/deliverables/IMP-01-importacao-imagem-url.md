# IMP-01 — Importação de imagem e metadados por URL

**Revisão:** 19/11/2026 — acesso no menu e adaptador Archeevo/AUC acrescentados.
**Estado:** DIGITARQ permanece verificado no Supabase; resolução pública do exemplo Archeevo e listagem de 55 imagens verificadas. A confirmação multi-provedor depende da aplicação manual da migração 032 e a validação integral no navegador ainda está pendente.

Esta revisão consolida as correções posteriores à auditoria inicial. O teste E2E relatado anteriormente pelo usuário é evidência histórica; não foi repetido nesta auditoria. O documento foi tratado como especificação a conferir, não como autorização para executar todos os seus próximos passos.

## 1. Escopo e identidade

Critério: importar referências de imagens por URL e exibir metadados sem armazenar os bytes permanentemente na aplicação. Os adaptadores consultam JSON; o navegador carrega a imagem da fonte pública e a cache temporária existente pode guardá-la no navegador.

IMP-01.01 representa os segmentos arquivísticos; IMP-01.02 liga o fundo ao lugar. Exemplo: `PT-ADVRL-PRQ-PVLP25-001-045_m0001.jpg`.

| Segmento | Modelo atual |
|---|---|
| PT | `archives.country_code` |
| ADVRL | `archives.code` |
| PRQ | `archival_funds.group_code` |
| PVLP25 | `archival_funds.code` |
| 001 | `archival_series.code` |
| 045 | `documents.unit_code` |
| m0001 | `images.frame_label` |

País e grupo são colunas, não tabelas próprias. Captura digital não equivale a número de fólio, página física ou frente/verso. O parser separa agora `unit=045` e `frame=m0001`. Séries 001/002/003 são mapeadas para batismo/casamento/óbito; sua generalização a outros arquivos exige curadoria. A geografia usa `archival_funds.place_id → places` e seus ancestrais, não uma decodificação automática de PVLPnn.

## 2. Entradas realmente aceitas

- URL no host `digitarq.arquivos.pt`, caminhos `documentDetails/<id>`, `documentMigrated/<id>`, `hierarchyTree/<id>` e `fileViewer/<docId>`. No link `fileViewer`, o identificador de 32 caracteres na rota é o documento; `selectedFile` na query identifica uma imagem desse documento.
- Identificador documental de 32 caracteres hexadecimais minúsculos.

Os IDs numéricos em `selectedFile` são IDs de imagem e não substituem o identificador documental da rota. Código de referência textual e URL direta da imagem não são entradas suportadas. Além dos portais citados, outros sites exigem adaptador e validação próprios. Aceitar uma hierarquia não implica importar recursivamente seus livros.

Também é aceito o endereço público `https://pesquisa.auc.uc.pt/viewer/descriptions/<id>` do Archeevo/AUC. O ID da descrição (numérico) é distinto dos IDs dos ficheiros digitais; o resolvedor só aceita HTTPS no host exato `pesquisa.auc.uc.pt` e na rota de descrição. Nenhuma URL arbitrária é buscada.

## 3. Implementação conferida

| Componente | Código e comportamento |
|---|---|
| Clientes | `src/database/digitarq.py` consulta descrições e disseminações; `src/database/archeevo.py` consulta descrições e `digitalobjects`, valida a hierarquia e converte `vault://` em URL pública de armazenamento. Não persiste bytes no servidor. |
| Resolver | `POST /api/imports/resolve`: prévia, campos faltantes e sugestão Places |
| Confirmação | `POST /api/imports/confirm`: proveniência, livro, imagens e capturas; identidade é por par provedor + ID externo |
| Autorização | `current_user` e `require_workspace_access` registrados em `main.py`; depende do nível de acesso |
| Visualização | `pages.with_image_urls`: URL assinada ou fallback `source_url` |
| Interface | `UrlImportPage.tsx`, rota `/import-url`, botão próprio no menu lateral |
| Persistência | Migrações 028/029: proveniência e imagem remota; 030: confirmação DigitArq; 031: reparação dos fundos; 032: confirmação para DigitArq e Archeevo e identidade documental por provedor (pendente de aplicação manual) |

DigitArq continua usando a RPC `confirm_digitarq_import` (migração 030). Após aplicação da migração 032, Archeevo usa `confirm_archival_import`: proveniência, livro, imagens e capturas são gravados em uma única transação. O bloqueio e o índice usam `(provider, external_id)`, evitando colisão entre IDs de portais diferentes. Repetir a confirmação para a mesma coleção e os mesmos IDs de imagens retorna registros existentes sem sobrescrever curadoria; outra coleção ou seleção retorna 409.

### 3.1 Metadados: DigitArq e Archeevo/AUC

No exemplo AUC `PT/AUC/PAR/MIR01/002/0064`, a descrição devolve título “Batismos”, datas inicial/final de 1911, detentor “Arquivo da Universidade de Coimbra”, nível `UI`, referência completa, produtor “Paróquia de Mira” e indicação de representação digital publicada. A API de objetos digitais devolve 55 imagens TIFF e as URLs públicas de disseminação e miniatura; o endpoint de armazenamento responde JPEG para visualização. Campos como dimensões, idioma, localização física, aquisição, âmbito e restrições de acesso/uso também existem na descrição.

Limite de integração: na consulta de 19/11/2026 o endpoint Archeevo devolveu `Access-Control-Allow-Origin: http://192.168.8.15:80`, inclusive quando o pedido veio de `localhost:5173`. A imagem direta pode ser carregada pelo navegador, mas cache via `fetch`/leitura do canvas em outra origem pode ser bloqueada. A validação no browser deve usar a origem permitida ou aguardar ajuste de CORS pelo provedor; não foi criado proxy no servidor para evitar transferir bytes em desacordo com IMP-01.

Os conceitos essenciais têm correspondentes nos dois portais (título, referência, nível, datas, arquivo, hierarquia, existência de imagens), mas os nomes e códigos não são idênticos. AUC usa `AUC/PAR/MIR01/002/0064`; DigitArq usa, por exemplo, `ADVRL/PRQ/PVLP25/001/045`. O código da série não determina o tipo de livro sem curadoria: no exemplo AUC, batismos é `002`, enquanto o DigitArq piloto usa `001`. O adaptador AUC classifica pelo título da série e guarda a resposta original em `documents.metadata.provider_metadata` para não descartar campos específicos do portal.

Consulta somente leitura ao Supabase ligado ao projeto: 6 livros, dos quais 5 têm `provider=digitarq`, 1 é legado sem provedor e 0 são Archeevo. Não há identidade AUC existente a colidir. `archives.code` é único globalmente, mas os códigos observados (`AUC` e `ADVRL`) são diferentes; fundos e séries têm unicidade contextualizada pelo arquivo/fundo. A migração 032 acrescenta o índice `(provider, external_id)`. Ainda não há colisão real a reparar. Para futuros espelhos do mesmo arquivo em portais diferentes, o `external_id` singular em fundos/séries deverá evoluir para uma relação de identidades por fonte, sem sobrescrever a identidade preexistente.

Aquisição temporária para Kraken/HTR, cache, revisões e limpeza são requisitos de evolução em `docs/human/../architecture/importacao-diretriz.md`, não funcionalidades validadas por esta importação.

## 4. Verificação ao vivo reproduzida

Consultas somente leitura em 17/11/2026:

| Consulta | Resultado |
|---|---|
| Fundo `f313eeebfe4a46d5a85d7120aa7e1527` | PT/ADVRL/PRQ/PVLP25, Paróquia de Sonim |
| Série `525e53ed4a974dcc907c36f4fb9a0813` | PT/ADVRL/PRQ/PVLP25/001, Registo de baptismos |
| Livro `c1ba02689fab407eb3500552465b2ef8` | PT/ADVRL/PRQ/PVLP25/001/045, 8 imagens |
| `/oai?verb=Identify` | HTTP 200, XML |
| `/oai?verb=ListMetadataFormats` | HTTP 200, XML |
| OAI GetRecord, formato ead, livro acima | HTTP 200, XML |
| `/rdigital/thumb?fileId=53487048` | HTTP 200, JPEG, CORS `*` |
| `/rdigital/dissemination?fileId=53487048` | HTTP 200, bytes JPEG, cabeçalho image/tiff, CORS `*` |

As sondas de imagem leram o início da resposta em streaming, sem salvar arquivos. São diagnósticos externos ao fluxo de importação, não testes do navegador. As sondas XML verificaram disponibilidade e tipo de resposta, não toda a estrutura EAD.

### Conferência das migrações após aplicação

| Migração | Evidência observada no Supabase |
|---|---|
| 028 — fontes arquivísticas | Consultas às tabelas `archives`, `archival_series`, `documents` e `images` retornaram as colunas e relações de proveniência esperadas. |
| 029 — origem remota | Imagem DIGITARQ existente com `source_url`, `external_page_id` e `storage_path=NULL`. |
| 030 — importação atômica | RPC `confirm_digitarq_import` disponível. Chamada com documento vazio e `p_pages=[]` retornou SQLSTATE `22023`, mensagem `Invalid import`, na validação anterior às escritas. |
| 031 — reparação dos fundos | Os dois fundos retornaram título, identificador e URL corretos, mantendo IDs e `place_id` anteriores. |

Fundos conferidos:

| Código | Título corrigido | Identificador documental |
|---|---|---|
| PVLP20 | Paróquia de Santa Valha | `a78533631d3d449594e9845a4b16cb1c` |
| PVLP26 | Paróquia de Tinhela | `39c092e0317a4c3aa620000fec8f7d39` |

A conferência foi feita por efeitos observáveis via API, não por leitura do histórico SQL de migrações. A existência da RPC foi confirmada no ambiente remoto; seu código completo, índice único, permissões e comportamento concorrente não foram inspecionados diretamente no catálogo remoto. Atomicidade, unicidade e permissões foram testadas com a migração local em PostgreSQL isolado (PGlite). Não houve gravação de acervo nesta conferência.

## 5. Testes e correções desta revisão

Antes da remoção do experimento descartado, os 17 testes indicados no documento anterior passaram: 10 do cliente ativo e 7 do parser experimental. O módulo experimental e seus 7 testes foram removidos e não contam como cobertura ativa.

Corrigidos: teste que sempre passava por conter `or True`, separação de unidade e captura no nome de arquivo, validação de host/caminho do link documental e comentário obsoleto da miniatura.

Comando final na raiz:

```powershell
.venv\Scripts\python.exe -m pytest tests/test_import_conformity.py tests/test_digitarq.py tests/test_workspace_auth.py tests/test_document_semantics.py tests/test_annotations.py -q
```

**61 testes aprovados**, reexecutados após a conferência das migrações. Incluem validação de hierarquia, origem canônica das imagens, lista vazia/duplicada/estranha ao livro, freguesia obrigatória, ancestrais administrativos, datas, ausência de escritas quando a entrada é inválida e resposta 503 se a migração não estiver disponível. Há aviso de depreciação TestClient/HTTPX, sem falha.

Também foram reexecutadas seis verificações em PostgreSQL isolado com `scripts/check-import-transaction.mjs`:

1. Importação atômica e repetição com os mesmos IDs.
2. Repetição conflitante preserva os dados existentes.
3. Falha na segunda imagem desfaz a transação, inclusive livro e suporte físico.
4. Lista vazia é rejeitada.
5. Índice único bloqueia duplicação independentemente da API.
6. RPC permitida ao backend e negada a `anon`/`authenticated`.

Todas passaram. O teste usa tabelas-base mínimas e as migrações reais de proveniência e suporte físico; não substitui um teste de concorrência entre servidores no ambiente remoto.

Na implementação anterior, `npx tsc --noEmit` e `npx vite build` passaram. Não foram repetidos nesta atualização documental, pois não houve alteração do frontend. Vite alerta para chunks maiores que 500 kB.

## 6. Correções de conformidade e escopo restante

| Pendência da auditoria | Correção e evidência |
|---|---|
| Fundo recebia os dados da série | `_provenance` percorre ancestrais e valida as referências fundo → série → livro antes de escrever. A migração 031 reparou PVLP20/PVLP26; resultado conferido via API. |
| Confirmação aceitava páginas vazias ou referências arbitrárias | Lista obrigatória e não vazia; IDs repetidos ou estranhos ao livro são rejeitados. URLs, nomes e ordem são reconstruídos dos metadados atualizados do provedor. |
| Gravações parciais e duplicação | RPC transacional, bloqueio por identidade e índice único na migração 030. Repetição compatível retorna os IDs existentes. Rollback e unicidade testados em banco isolado. |
| Vínculo Places não obrigatório | Exige `place_id` de tipo `freguesia` ou `freguesia_atual`, com concelho e distrito derivados dos ancestrais; textos avulsos não substituem o vínculo. |
| Datas remotas não persistidas e período invertido | Anos ausentes usam as datas da fonte; validação rejeita ano inicial posterior ao final e ausência total de período. |
| Troca da freguesia sugerida não abria a pesquisa | Estado explícito de uso da sugestão; trocar abre a pesquisa e desativa o vínculo anterior. A seleção manual prevalece também na apresentação da localização. Typecheck/build aprovados; interação ainda não repetida no navegador. |

As pendências acima foram tratadas no código e nas migrações. A conferência remota não equivale à validação integral de todos os caminhos do aplicativo: não houve nova importação autenticada pelo navegador nem upload real nesta revisão.

### Limitações excluídas deste escopo pelo usuário

Criação inline de coleção, preenchimento de dimensões remotas e integração remota Kraken/HTR permanecem em outro escopo. Não são apresentadas como concluídas ou incluídas nas correções acima.

## 7. Referências e preservação

- [Livro de exemplo no DIGITARQ](https://digitarq.arquivos.pt/documentDetails/c1ba02689fab407eb3500552465b2ef8).
- [Auditoria arquitetural](../architecture/importacao-auditoria.md).
- [Diretriz de evolução](../architecture/importacao-diretriz.md).

O código próprio experimental foi excluído. A cópia de terceiros em `app/escriptorium` foi preservada; seus importadores não integram este caminho FastAPI. O agente que editar o projeto aplica automaticamente as migrations necessárias e verifica via API, conforme `AGENTS.md`. A correção dos metadados dos fundos já está refletida no banco; esta conferência não apagou nem alterou dados do acervo.
