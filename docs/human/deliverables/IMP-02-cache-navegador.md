# IMP-02 — Cache no navegador e imagem local temporária

**Revisão:** 17/11/2026 — correções posteriores à auditoria.
**Estado:** pendências da auditoria tratadas no código e cobertas pelos testes descritos abaixo. Kraken real validado com imagem temporária; gravações do teste foram simuladas para preservar o acervo. Não foi necessária nova migração.

## 1. Escopo

Permitir importar, visualizar e processar imagens mantidas no navegador, preservando no servidor a identidade documental e as anotações produzidas, sem exigir armazenamento permanente das imagens na aplicação.

### 1.1. Definições e condições de funcionamento

As imagens ficam na cache IndexedDB do navegador e podem ser removidas manualmente pelo usuário. No registro de imagens locais, o servidor recebe somente metadados; os bytes são enviados quando o usuário solicita segmentação.

Metadados, áreas, linhas, palavras e transcrições permanecem no servidor independentemente da disponibilidade da imagem na cache.

O navegador pode remover dados por quota, limpeza de dados ou política de armazenamento. O aplicativo não executa limpeza automática de imagens nem garante permanência absoluta da cache.

## 2. Localização e visualização

| `byte_location` calculado | Origem |
|---|---|
| `storage` | `storage_path` preenchido; upload legado |
| `remote` | `source_url` preenchido, sem caminho de Storage |
| `browser` | Sem caminho de Storage nem URL de origem |

`imageCache.ts` usa IndexedDB `htr-image-cache`, versão 2, stores `images` e `preferences`. A migração de versão da cache é automática e preserva as entradas existentes. Não é migração Supabase.

Uma imagem remota com cópia local válida é exibida por blob URL, inclusive offline. Se há hash conhecido, uma cópia com hash diferente não é usada. Sem cache, a exibição depende da URL remota. Falha de IndexedDB não impede carregar metadados ou tentar a fonte remota.

A gravação só retorna sucesso em `transaction.oncomplete`; falha ou aborto posterior ao sucesso de uma requisição rejeita a operação. Mudança de versão encerra a conexão antiga para evitar bloqueio da atualização da base.

### Remoção manual

O botão de remoção apaga a cópia da página, sua cópia de recuperação conhecida e revoga a blob URL. Para página remota, grava preferência persistente para não baixar automaticamente outra cópia, inclusive quando havia download em andamento. A exibição pode continuar pela fonte externa. Uma imagem local fica sem visualização até o usuário reenviar o mesmo arquivo. Anotações não são apagadas.

## 3. Importação local recuperável

1. O navegador calcula dimensões e SHA-256.
2. Antes do pedido de cadastro, confirma uma cópia local de recuperação sob `pending:<sha256>` na IndexedDB. Falha de cache nesta fase impede o cadastro remoto.
3. `POST /api/pages/import-local` recebe somente metadados; aceita até 500 imagens por pedido e rejeita ordens, hashes ou nomes repetidos no lote.
4. O backend lê todas as páginas do livro com paginação e valida o lote inteiro antes de inserir. Uma posição ou nome ocupado por outro arquivo retorna 409. **Não há upsert de imagem neste fluxo.**
5. Novas imagens são inseridas em uma única operação de lote. Os índices existentes de ordem e hash protegem contra concorrência; conflito retorna 409 sem substituir imagens.
6. Se o hash já existe no mesmo livro e as dimensões coincidem, retorna a imagem existente, sem alterar ordem, status, geometria, identidade ou nome. Isso permite restaurar a cache depois de resposta perdida ou falha parcial.
7. O frontend associa a resposta pelo hash, não pela ordem proposta, e resolve a blob URL. Se a associação local falhar, a cópia `pending:<sha256>` permite recuperação por hidratação ou reenvio.

A gravação de imagens em lote é atômica; a criação do suporte físico ocorre depois e é recuperável. `_ensure_capture` reutiliza folha provisória, face e captura já criadas em tentativa anterior sem sobrescrever campos de curadoria. Não se afirma que todas as chamadas REST do fluxo sejam uma transação única.

Cópias de recuperação também ocupam espaço. Permanecem locais e não são apagadas automaticamente; a remoção manual da página remove a cópia de recuperação correspondente quando o hash é conhecido. Arquivos preparados antes de uma importação que falhou podem permanecer como entradas de recuperação; um gerenciador geral de armazenamento não faz parte deste entregável.

## 4. Segmentação e identidade da imagem

### 4.1. Aquisição

- Storage: leitura do objeto existente.
- Remota: HTTPS em `digitarq.arquivos.pt`, sem seguir redirecionamentos, streaming, timeout de 60 segundos e limite de 200 MiB (200 × 1024 × 1024 bytes).
- Local/browser: `POST /api/pages/{id}/segment-upload`; somente página local com hash cadastrado pode usar esse envio.

O upload é lido em blocos de 1 MiB e rejeitado com 413 ao ultrapassar o limite. Esse limite é aplicado pela rota à leitura do arquivo; não substitui limites de corpo HTTP no proxy nem impede o spool temporário do parser multipart antes da execução da rota.

Antes do Kraken, `_validate_image_content` verifica conteúdo não vazio, tamanho, SHA-256 esperado, imagem válida pelo Pillow e dimensões cadastradas. Falhas não substituem geometria e não iniciam o Kraken. O mesmo validador atende imagens de Storage, remotas e enviadas pelo navegador.

Para fonte sem hash, a primeira segmentação pode fixar hash e dimensões somente quando ainda não existem áreas. A escrita condicionada ao hash nulo evita sobrescrever uma identidade concorrente. **Imagens históricas sem hash e com áreas existentes são bloqueadas com 409**: o sistema não tem como provar retrospectivamente que os bytes atuais são os mesmos que originaram a geometria. Exigem validação da imagem original antes de novo processamento; as anotações permanecem intactas.

### 4.2. Execução e persistência

O endpoint continua aguardando o resultado, mas a validação e `_process_segment` rodam em thread de trabalho via `run_in_threadpool`, sem executar Kraken ou REST síncrono no event loop da rota. O estado de progresso pode ser consultado enquanto o processamento ocorre.

O Kraken recebe um arquivo em `TemporaryDirectory`, com os bytes originais. O arquivo é removido após a execução, inclusive na saída por erro. O multipart também pode usar armazenamento temporário gerido pelo framework; não há promessa de zero uso de disco durante o processamento.

O PAGE XML é resultado de processamento e continua sendo enviado ao Storage. Linhas, palavras e transcrições seguem para as tabelas existentes. Polígonos e baselines são mantidos em coordenadas da imagem original. Áreas humanas são usadas como áreas físicas de associação; proximidade não cria registros documentais.

A rotina de persistência protege elementos com `origin='human'` ou `is_verified`. Resultados automáticos não verificados podem ser substituídos em uma nova segmentação. O teste confirmou que área, linha, palavra e transcrição protegidas não foram sobrescritas ou apagadas. Isso não constitui garantia de preservação de todos os elementos automáticos.

A imagem permanece no navegador depois da segmentação para revisão de polígonos e transcrições. Cada novo pedido de segmentação local envia os bytes novamente; “envio pontual” não significa envio único durante toda a vida da página.

## 5. Pendências da auditoria e correções

| Achado | Tratamento |
|---|---|
| Upsert trocava a imagem de posição já anotada | Pré-validação integral, INSERT em lote e rejeição de posição ocupada; hash existente recupera o mesmo registro |
| Lote ou cache falhava deixando página sem bytes recuperáveis | Cache confirmada antes do cadastro, cópia de recuperação por hash, reenvio idempotente e suporte físico recuperável |
| Cache remota não era usada offline | Resolução prioriza blob local válido; hash divergente é rejeitado |
| Kraken bloqueava a rota assíncrona | Processamento e validação em thread de trabalho |
| Upload sem limite/hash obrigatório | Leitura limitada em blocos; hash obrigatório para página browser; fonte remota não pode usar upload arbitrário |
| Dimensões/origem alterada podiam invalidar geometria | Validação comum de hash e dimensões; primeira referência só sem áreas existentes |
| IndexedDB reportava sucesso antes do commit | Resolução no evento de conclusão da transação e rejeição de aborto |
| Remoção manual era desfeita por download/reabertura | Preferência persistente de bloqueio, verificada na transação de gravação remota |
| Dois testes exigiam inferência por intervalo vertical | Substituídos por testes de não inferência documental e preservação de geometria humana |

## 6. Verificação final

### Backend

```powershell
.venv\Scripts\python.exe -m pytest tests/test_import_conformity.py tests/test_digitarq.py tests/test_workspace_auth.py tests/test_document_semantics.py tests/test_annotations.py tests/test_backend_api.py tests/test_image_cache_backend.py -q
```

**95 testes aprovados; nenhuma falha.** Permanece aviso de depreciação TestClient/HTTPX. As duas falhas anteriores foram tratadas atualizando testes de um comportamento documental removido, sem reintroduzir inferência por distância.

### Frontend

Em `app/frontend`:

```powershell
node scripts/check-image-cache.mjs
npx tsc -b
npx vite build
```

Seis cenários de cache aprovados com `fake-indexeddb`: imagem local, aborto após sucesso da requisição, recuperação de resposta perdida/remoção, cache remota offline e bloqueio persistente, remoção durante download, divergência de hash. São testes do código real com IndexedDB simulado, não automação de um navegador real.

Typecheck do projeto (`tsc -b`) e build aprovados. Os avisos de chunks maiores que 500 kB permanecem.

### Kraken real

```powershell
.venv\Scripts\python.exe scripts/check-temporary-kraken.py data/page2-review/page2.jpg data/page2-review/imp02-kraken-validation.xml
```

Reexecutado após as correções com imagem de 2250 × 1500 pixels:

- **37 linhas com polígonos e baselines, 263 palavras e 37 transcrições**; OCR ativo.
- Bytes no arquivo temporário iguais ao original.
- Área humana de teste mantida e linhas associadas a ela.
- Arquivo temporário removido no final.
- 29 elementos listados em `skipped` pelo parser; não se declara retenção integral de todos os elementos emitidos pelo Kraken.

O executável e OCR foram reais. Banco, Storage e cadastro foram simulados: nenhum dado do acervo foi alterado. O PAGE XML de diagnóstico está no caminho acima.

## 7. Limites da validação e operação

- Não foi repetido o fluxo HTTP autenticado completo com IndexedDB real e gravação de resultados no Supabase. Os testes distinguem explicitamente execução real do Kraken, persistência simulada e testes unitários.
- A aplicação não garante permanência de dados do navegador; mantenha o arquivo original disponível para recuperação.
- A confirmação local usa os índices existentes de ordem e SHA-256. Não houve nova migração nem alteração de esquema nesta correção.
- Fontes históricas sem hash e já anotadas permanecem protegidas por bloqueio conservador; o sistema não adivinha a identidade original.
- Gerenciamento geral de espaço, novos provedores e otimização do tamanho do bundle continuam fora deste escopo.
- O upload legado em Storage permanece disponível; a interface de importação local usa o fluxo de metadados/cache.
