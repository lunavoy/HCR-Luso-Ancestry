# Anotação paleográfica — Sprint 01

A ferramenta amplia o app atual, em Python/FastAPI e React/TypeScript/Vite.
Reutiliza Konva, autenticação, imagens, cache IndexedDB, linhas e palavras
persistidas pelo fluxo Kraken. Não altera o Kraken, seus modelos, nem substitui
o editor, a transcrição de linhas ou a organização documental existente.

## Ativação

1. O agente que implementar ou ativar esta funcionalidade aplica
   automaticamente `supabase/migrations/040_paleography.sql` no projeto
   Supabase configurado e verifica o resultado via API, conforme `AGENTS.md`.
   É uma transação aditiva: cria
   cinco tabelas, uma função e um bucket privado, sem reescrever dados antigos.
   Não executar repetidamente uma migração já aplicada.
2. Confirmar as dependências com o Python do projeto:
   `.venv\Scripts\python.exe -m pip install -r requirements-paleography.txt`.
   FastAPI, OpenCV, NumPy, Pillow, Shapely e Supabase já estavam instalados
   nas versões listadas. PyTorch/CUDA e Kraken permanecem na infraestrutura
   existente e são destinados ao reconhecimento atual e às etapas futuras.
   Konva e react-konva já constam no lockfile do frontend.
3. Subir o backend exclusivamente por `scripts\start-backend.cmd` ou
   `scripts\start-backend.ps1`, conforme `AGENTS.md`. No frontend, executar
   `npm run dev` em `app/frontend`.
4. Abrir **Transcrição e revisão → Verificação de caracteres**, escolher
   livro/página/linha; ou usar **Verificar caracteres** no editor de página.
   Salvar primeiro quaisquer alterações nas linhas do editor.

A migração não é aplicada automaticamente. Se ausente, a nova API retorna 503
com a indicação do arquivo necessário. As demais áreas do app continuam usando
suas rotas existentes. A interface é acessível a contribuidores; alterações de
uma anotação exigem seu autor ou um administrador. Leituras seguem o acesso
compartilhado do acervo atual, sem inventar um novo modelo de permissões.

## Fluxo de trabalho

- Escolher uma linha já segmentada e salva. Ela deve ter uma imagem com SHA-256
  confirmado; não se atribui uma identidade nova a uma imagem sem referência.
- Arrastar um retângulo ou usar **Polígono** para desenhar um contorno novo por
  cliques, sem depender dos quatro cantos do retângulo. Concluir com o botão,
  Enter ou um clique no primeiro ponto. Backspace/desfazer retira o último ponto
  do desenho; Esc/cancelar abandona o desenho novo e conserva o contorno anterior.
- Usar **Editar vértices**, como no visualizador documental: arrastar move um
  ponto, clicar/tocar no ponto médio verde acrescenta um vértice e o botão direito
  remove um vértice. Também é possível selecionar um ponto e usar Delete ou
  **Excluir vértice**. Há no mínimo três e no máximo 500 pontos. Um retângulo passa
  a polígono ao editar seus vértices; os traços auxiliares são preservados. As
  alterações entram no formulário e são persistidas por **Salvar anotação**.
- Para outro caractere, usar **Novo caractere**: limpa a seleção e ativa Retângulo.
  Contornos e traços de caracteres diferentes podem sobrepor-se, inclusive quando
  um contorno está inteiramente dentro de outro. As ferramentas de desenho não
  selecionam as anotações existentes. Para voltar a uma anotação, usar **Selecionar**
  ou a lista; a lista permite escolher cada caractere mesmo com contornos coincidentes.
  **Outros contornos** permite ocultar as marcações vizinhas durante o desenho.
- Usar Traços para desenhar percursos auxiliares. É possível desfazer o último
  traço; desenhar outro contorno substitui a geometria e inicia novos traços.
- Preencher leitura (identificada, incerta ou desconhecida), caractere/sequência,
  categoria, variante, posição, legibilidade e observação. Unicode é calculado
  por ponto de código e aceita alfabetos não latinos e sequências combinantes.
  Leitura desconhecida mantém o caractere vazio. Associação à palavra é explícita
  e opcional; ela precisa pertencer à mesma linha.
- Salvar. A identificação e a geometria são persistidas primeiro; em seguida,
  gera-se o recorte. Se o processamento falhar, o rascunho salvo pode ser
  recuperado e o botão Gerar recortes permite tentar novamente.
- Conferir o original e as versões processadas; validar apenas depois dessa
  inspeção. Editar a anotação devolve seu estado a rascunho. Mudar o contorno
  invalida os recortes ativos e exige nova extração.
- Consultar a procedência, editar ou excluir. Exclusão é lógica: histórico e
  arquivos antigos permanecem preservados para auditoria.

## Coordenadas e evidência

As geometrias e os traços usam `page_normalized`: x / largura e y / altura da
**página original**, no intervalo [0,1]. Nunca são relativos ao recorte da linha,
ao zoom, à rotação visual do editor ou à janela. O canvas transforma o ponteiro
considerando escala, translação e origem do recorte. A API rejeita geometrias
degeneradas, polígonos cruzados e coordenadas inválidas. A seleção precisa
intersectar a linha associada, mas pode incluir ascendentes e diacríticos fora
do contorno da linha.

OpenCV extrai um retângulo com floor nos limites inferiores e ceil nos superiores.
Os pixels do original são preservados em PNG sem traços sobrepostos. Escala de
cinza, CLAHE, binarização Otsu e máscara do polígono são arquivos independentes.
Os traços manuais não são incluídos em nenhum raster. Hash, dimensões e limites
em pixels são registrados por derivado; os bytes originais não são modificados.
O processamento verifica SHA-256 e dimensões antes de recortar. Limite do recorte:
16 milhões de pixels. Para imagens locais, os bytes originais vêm da mesma cache
usada pelo app; nenhuma captura do canvas anotado é enviada.

O texto atual da linha é contexto. As hipóteses HTR e seus metadados são guardados
em um snapshot separado da identificação humana. Não há probabilidade visual por
caractere, alinhamento automático de glifos ou combinação de probabilidades nesta
etapa. A interface não inventa caixas de caracteres a partir da largura do texto.

## Persistência e procedência

- `glyphs`: identidade, vínculos com `images`, `lines` e opcionalmente `words`,
  hash/dimensões da fonte, snapshot da origem, autor, revisão e validação.
- `glyph_annotations`: contorno e traços em coordenadas normalizadas.
- `paleographic_labels`: interpretação humana e variantes, sem predições misturadas.
- `glyph_images`: referências no bucket privado `paleography`, hashes, limites
  do recorte e versões históricas. O banco não guarda os arquivos de imagem.
- `glyph_revision_history`: snapshot completo por revisão, pesquisador, operação
  e data. As alterações do agregado e seu histórico são atômicos por RPC.

Todas as tabelas têm RLS e acesso direto revogado de `anon`/`authenticated`.
Apenas a API autenticada usa a chave de servidor; a função é SECURITY INVOKER
e executável somente pela service_role. Imagens são servidas por URLs assinadas.
O histórico não concede UPDATE/DELETE à service_role. Edições concorrentes exigem
`expected_revision`; a versão é conferida novamente dentro da transação.

Se a linha/palavra for removida, o vínculo físico fica nulo e o snapshot original
continua disponível. O painel da página exibe amostras com linha removida; não
as reassocia por proximidade e não permite validá-las ou editar a origem de forma
silenciosa. Reassociação explícita de amostras é trabalho futuro. Mudanças na
geometria da linha original impedem validação até revisão da origem.

Os conceitos de área e unidade documental seguem `../algorithms/segmentacao-semantica.md` em `docs/human/algorithms/`.
Nenhum registro é criado ou associado a partir da geometria do glifo. O `record_id`
existente na área de origem é apenas registrado no snapshot, quando houver.

Uploads usam caminhos imutáveis. Se houver falha, a limpeza consulta referências
confirmadas no banco antes de apagar arquivos: uma resposta de commit perdida
não pode causar a exclusão de um recorte já associado. Arquivos históricos não
sofrem limpeza automática.

## API

Prefixo `/api/paleography`; todas as rotas exigem autenticação do workspace.

| Método | Caminho | Função |
|---|---|---|
| POST | `/annotations` | Criar a partir de linha existente, geometria e rótulo |
| GET | `/annotations/{id}` | Consultar agregado e URLs assinadas |
| PATCH | `/annotations/{id}` | Editar com `expected_revision` |
| DELETE | `/annotations/{id}?expected_revision=N` | Excluir logicamente |
| GET | `/annotations/{id}/history` | Consultar revisões, inclusive após exclusão |
| GET | `/lines/{id}/glyphs?offset=N` | Listar por linha, 100 por página |
| GET | `/pages/{id}/glyphs?offset=N` | Listar por página, incluindo amostras desvinculadas |
| POST | `/glyphs/{id}/process` | Multipart: `expected_revision` e `file` original opcional |
| POST | `/glyphs/{id}/validate` | Confirmar revisão humana |

Depois de aplicar a migração, verificar pela API: criar anotação, consultar,
processar usando a imagem original, editar, validar, consultar histórico e excluir.
Confirmar também a leitura dos recortes com URLs assinadas. O teste local usa um
PostgreSQL isolado; ele não substitui essa confirmação no Supabase do projeto.

Referências consultadas: [uploads no Supabase Storage](https://supabase.com/docs/guides/storage/uploads/standard-uploads)
e [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Verificação local

```powershell
.venv\Scripts\python.exe -m pytest -q tests/test_paleography.py
cd app\frontend
npm run build
```

`scripts/check-paleography-db.mjs` aplica a migração em PGlite isolado e testa
privilégios, CRUD, transação, conflitos, preservação de amostras e auditoria.
`scripts/check-paleography-ui.mjs` usa Playwright/Chrome headless, Vite e dados
sintéticos isolados para testar desenho, traços, formulários e o ciclo de revisão.
Os comentários desses scripts indicam como instalar suas dependências temporárias.
Os testes não escrevem no Supabase do projeto.

Verificação desta entrega (22/11/2026): os 22 testes novos de paleografia
passaram, assim como os 66 testes relacionados de autenticação, imagens,
semântica e API. Build/TypeScript, lint dos arquivos novos, teste SQL isolado
e teste de interface passaram. A suíte ampla encontrou seis falhas anteriores
nos testes de importação/metadados; elas foram reproduzidas também com as rotas
de paleografia desativadas em memória, sem alterar os arquivos do app.
Esses testes antigos não acompanham o usuário obrigatório na importação ou as
validações atuais do tipo de coleção e seus mocks. Não foram alterados nesta etapa.
A migração remota e a confirmação posterior via API devem ser concluídas
automaticamente pelo agente responsável, conforme `AGENTS.md`; sem acesso ao
projeto Supabase, a ativação permanece bloqueada.

## Evolução prevista

Esta entrega cobre a fundação de anotação do Sprint 01. Não treina uma CNN com
dados insuficientes nem converte revisões humanas em resultados de máquina.

1. Dataset: amostras aprovadas, versões imutáveis, qualidade e normalização.
   Apenas leitura identificada, revisada, com imagem válida poderá tornar-se uma
   classe supervisionada. Incertos/desconhecidos continuam úteis para pesquisa.
2. Primeiro classificador visual em PyTorch: CNN e classificação de caracteres.
3. Similaridade: embeddings, Triplet/Contrastive Loss, comparação entre escribas
   e variantes. Manter os recortes originais como referência.
4. Contexto: reaproveitar hipóteses de sequência Kraken e alinhamento, mantendo
   visual/contextual distintos; combinação calibrada num conjunto de validação,
   sem multiplicação ingênua de probabilidades dependentes.
5. Aprendizagem iterativa: datasets, amostras de treinamento, versões de modelos,
   predições e avaliação separadas das tabelas humanas, com publicação controlada.

A avaliação deverá separar reconhecimento individual e transcrição contextual:
acurácia por caractere, precisão/recall por classe, F1 macro, matriz de confusão,
calibração e generalização para documentos/escribas fora do treino. Documentos e
escribas devem ser considerados na separação dos conjuntos, evitando vazamento.
As entidades futuras `training_samples`, `model_versions` e
`recognition_predictions` serão introduzidas com os respectivos fluxos reais.
