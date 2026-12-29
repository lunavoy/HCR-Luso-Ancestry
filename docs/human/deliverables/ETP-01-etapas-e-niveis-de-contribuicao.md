# ETP-01 a ETP-06 — Etapas e níveis de contribuição

**Revisão:** 03/12/2026 · **Estado:** implementado, sem uso real (falta aplicar a
migração 059 e fazer o percurso com conta autenticada).

Referência: [etapas-e-niveis-de-contribuicao.md](../product/etapas-e-niveis-de-contribuicao.md).
O trabalho passa a ter três etapas, que são abas de primeiro nível: **Segmentar**
(onde está a escrita), **Lapidar** (o que está escrito) e **Contextualizar**
(o que aquilo documenta). A Vila dos antepassados é a recompensa e fica fora
dessa sequência.

## Regra comum (ETP-02)

| Nível | Peso | Segmentar | Lapidar | Contextualizar |
|---|---|---|---|---|
| Videira | 2 | contorno, separar linhas, acrescentar palavras | corrigir ou confirmar **uma ocorrência de palavra**; sugerir leitura | nomes, data do evento, nascimento declarado, local |
| Cacho | 5 | + classificar a área e associá-la a um registo | + editar e confirmar a **linha inteira**, com justificativa | + papéis, parentescos, residência, ocupação, assinaturas, outras datas |
| Vinho | 10 | + continuidade, composição e Perícia | + comparar leituras e **fixar o gabarito** | + hipóteses com indício e alternativas |
| Administração | 10 | tudo (papel separado) | tudo | tudo |

- Um alvo fica **validado com soma ≥ 10** na mesma versão e na mesma decisão.
- **Um voto ativo por conta:** vale a última decisão de cada conta. Repetir uma
  confirmação não soma; trocar a confirmação por dúvida retira o voto.
- Votos antigos sem peso gravado valem como Videira (2). Para a geometria, três
  decisões antigas somam 6 e pedem reconferência.
- O servidor decide (operação, nível, alvo, campos, versão). A rota geral de
  anotações aplica as mesmas regras: a Videira não substitui nem confirma a linha
  inteira por ali (403); classificar e associar exigem Cacho; continuidade e
  composição exigem Vinho.
- Código: `app/backend/app/core/contribution_rules.py` (pesos, operações, campos
  por nível, leitura e gravação dos eventos), `core/line_review.py`,
  `core/segmentation_review.py`.

Os eventos de cada etapa ficam em `workspace_changes` (só inserção), com autor,
nível e peso no momento do ato: `segmentation` (geometria, classificação,
associação, continuidade, composição), `reading` (palavra, sugestão, linha,
gabarito) e `context` (marcação, voto, remoção, hipótese, revisão). Os votos da
linha continuam em `line_validation_events`.

## ETP-01 · Três abas de primeiro nível

- Rotas: `/etapas/:etapa` (escolha do livro e do registo, retomada),
  `/segmentar/:página`, `/lapidar/:registo`, `/contextualizar/:registo`.
- Cabeçalho comum (`components/stages/StageTabs.tsx`): etapa, livro, página ou
  registo, nível com ícone e nome, progresso na unidade certa e a mensagem e ação
  do nível (tabela «Mensagens e ações ao entrar em cada aba»).
- Menu lateral: grupo **Etapas** (Segmentar, Lapidar, Contextualizar) e grupo
  **Recompensa** (Vila, Minha missão). «Correção de linhas» passou a Lapidar; os
  links antigos continuam a abrir.
- Retomada: o último item de cada etapa e o rascunho de cada linha ficam no
  navegador. Abrir uma aba ou navegar nunca grava voto.
- Estados com símbolo além da cor (✓ validada, ? dúvida, ○ pendente, – sem
  leitura, ! reconferir); foco visível e navegação por teclado (Alt+↑/↓ troca de
  linha; setas trocam de palavra); layout de uma coluna em ecrã estreito, com
  alternância Texto/Ficha que preserva a seleção.

## ETP-03 · Lapidar

API `app/backend/app/api/lapidar.py` e ecrã `pages/LapidarPage.tsx`.

| Rota | Quem | O quê |
|---|---|---|
| `GET /api/lapidar/records/{id}` | todos | índice completo do registo (inclui componentes noutras páginas, exclui o vizinho), recortes, palavras, sugestões, resumo e primeira pendência |
| `GET /api/lapidar/documents/{id}/records` | todos | fila do livro com o progresso de cada registo |
| `POST /api/lapidar/lines/{id}/word` | Videira+ | corrigir ou confirmar **uma** ocorrência (`token_index`); uma contribuição por gesto |
| `POST /api/lapidar/lines/{id}/suggestion` | Videira+ | leitura possível; não altera o texto nem o peso |
| `POST /api/lapidar/lines/{id}/line` | Cacho+ (gabarito: Vinho+) | versão integral com justificativa; dúvida; gabarito |
| `GET /api/lapidar/lines/{id}/history` · `POST /api/lapidar/compare` | todos | versões, decisões e diferença caractere a caractere |

- Cada gravação envia a versão vista (`base_transcription_id`). Se outra pessoa
  alterou a linha, a resposta é 409 com o estado atual; a proposta continua na
  tela para comparar.
- Uma versão validada nunca é sobrescrita: alterar o texto arquiva a versão em
  `line_revision_history` e cria outra, que começa sem votos.
- O registo fica pronto para Contextualizar quando todas as linhas textuais têm a
  versão corrente validada. Texto principal sem linhas volta para Segmentar; um
  selo sem escrita integra a composição sem linha fictícia.

## ETP-04 · Contextualizar

API `app/backend/app/api/contextualizar.py` e ecrã `pages/ContextualizarPage.tsx`.

- Bloqueado enquanto houver linha pendente: mostra cada linha, o motivo («sem
  leitura», «com dúvida», «aguardando validação») e o atalho para Lapidar.
- Marcação por trecho (`line_id`, versão e intervalo de palavras) e campo. Os
  campos dependem do nível e do tipo de registo. O local indica a origem: texto do
  assento ou metadados do livro.
- Marcação com peso; mesma marcação de outra pessoa soma como voto. Se a leitura
  da linha muda, a marcação passa a «reconferir».
- Hipóteses (Vinho): afirmação, alternativas, indícios, marcações usadas, local,
  período e «aproximada». Outro Vinho apoia ou contesta; o autor retira. Uma
  hipótese nunca vira facto nem entra na ficha derivada.
- Trecho em várias linhas (05/12/2026): Shift+clique estende o trecho para as
  linhas seguintes. A marcação guarda um segmento por linha (a primeira linha
  com o texto inteiro; as seguintes com `group_key = ctx:<campo>:span:<id>`),
  sem migração. Cada linha confere a própria versão.
- Ordem de leitura (05/12/2026): sem ordem automática por função, porque cada
  tipo de registro se organiza de um jeito. No índice da Lapidar (e em
  «Organizar a ordem» na Contextualizar), do Cacho em diante, arrasta-se cada
  linha dentro da sua área e o título de um bloco para mover a área inteira
  dentro da página; Alt+↑/↓ move a linha selecionada e Alt+Shift+↑/↓ o bloco
  dela. A ordem é gravada ao soltar: a das áreas no evento `reading_order` do
  registro, a das linhas no reading_order de cada linha. Sem ordem arrastada,
  vale a da página; linhas desenhadas depois da IA (ordem 0) entram pela
  posição vertical.

## ETP-05 · Segmentar

API `app/backend/app/api/segmentar.py` e painel `components/stages/ClassifyPanel.tsx`
no editor (camada Áreas).

- Classificação (Cacho), associação por `record_id` explícito (Cacho),
  continuidade (Vinho) e «Composição conferida» (Vinho, considerando todas as
  páginas) são julgamentos separados da geometria.
- O servidor confere o valor visto antes de gravar (409 se mudou) e reabre a
  composição quando um componente muda.
- `parent_id`, proximidade ou contenção nunca decidem o pertencimento.
- Área, registro paroquial e sub-área (04/12/2026, ver
  [segmentacao-semantica.md](../algorithms/segmentacao-semantica.md)): a interface diz
  «área» em vez de «região». A função «Registro paroquial» (`record`) é a área
  inteira e já propõe um registro novo do tipo do livro (ou aponta o registro
  que começou noutra página); «Área sem classificação» volta a área ao estado
  sem função. Uma sub-área mostra primeiro, como sugestão, o registro da área
  inteira que a contém. A imagem e o painel dizem «Registro paroquial» (e o nome,
  quando já se sabe), sem repetir «Batismo». A Videira, na camada Áreas, só vê
  registros paroquiais e áreas sem função: o servidor filtra a lista, a
  conferência em lote e a conclusão da página (`view=videira` na vista da
  administração). Migração `060_vocabulario_area.sql` (só rótulos de
  `region_types`) por aplicar.
- Função e registro (04/12/2026): as funções aparecem agrupadas (partes de um
  registro, da página, do livro). Batismo, casamento ou óbito não se escolhe no
  painel: um «+ Novo registro» recebe o tipo dos metadados do livro
  (`segmentar.book_record_type`); termo de abertura, de encerramento e índice
  formam a unidade do mesmo tipo da função. Sem função definida, o registro não
  se escolhe; número, cabeçalho e anotação da página ficam sem vínculo. A
  assinatura pode pertencer a um registro (padre, padrinhos, testemunhas) ou não
  (rubrica de quem numerou o livro). A lista mostra os registros desta página
  primeiro e as páginas de cada um; «Não pertence a um registro» é uma decisão
  gravada, distinta de «ainda não escolhido».
- Um só «Salvar alterações» (04/12/2026): função, registro e continuidade
  escolhidos no editor ficam guardados (`utils/pendingLabels.ts`, marca «a
  salvar» com desfazer) junto com os contornos e não exigem salvar antes. Ao
  salvar, o editor grava os contornos, depois as funções e por fim os
  registros (um «registro novo» escolhido para várias partes é criado uma vez).
  Uma área recém-desenhada já aceita função e registro. Depois de gravar, o
  editor relê a página e atualiza a versão usada no próximo salvamento; antes,
  cada classificação deixava a página como «alterada» e pedia outro
  salvamento. A recusa do servidor (valor mudou, escolha inválida) aparece na
  mensagem e a escolha volta ao valor do acervo; falha de rede mantém a escolha.
- A imagem mostra o mesmo número do painel («Palavra 3» nos dois lugares); as
  áreas levam o número antes da função.
- Painel direito do editor (03/12/2026): só segmentação, sem abas. Mostra o
  nível, as camadas Áreas, Linhas e Palavras, uma orientação curta do nível e
  os contadores da página e do livro. Videira: dizer se cada área é um registro
  paroquial. Cacho: + função e registro de cada sub-área. Vinho: +
  continuidade, composição e atalho para a Perícia (frente, verso, manchas). A
  administração troca de camada livremente e pode ver o painel como cada nível.
  A segmentação pela IA fica em Coleções; o painel só a oferece numa página
  que ainda não passou pela IA.
- Dois painéis à direita da imagem (04/12/2026), para nada precisar de rolagem.
  O principal confere as áreas: nível, camadas, orientação, contadores, ações e
  «Áreas desta página», agora uma grade com os mesmos números da imagem. Ao lado
  dele, o de detalhes mostra a área selecionada («Área 8 · Parágrafo
  principal»), função e registro, continuidade e composição (Vinho), o atalho
  para a Perícia e, para a administração, os pontos do treino. A Videira só tem
  o painel principal. Os dois juntos ocupam cerca de 58% da tela; cada um pode
  ser alargado ou estreitado, e os detalhes recolhem numa faixa estreita. Em
  telas com menos de 1180 px de largura os detalhes voltam para dentro do painel
  principal.
- Clique seleciona sem mexer na vista; duplo clique, «Ajustar» ou E abre os
  pontos do contorno e aproxima o item.
- A geometria usada no treino precisa de peso 10 na versão vigente
  (`segmentation_review.enrich_training_lines` → `geometry_weight`).

## ETP-06 · Vila como recompensa e créditos

API `app/backend/app/api/credits.py`.

- `GET /api/credits/records/{id}`: quem fez o quê no registo, por papel (delimitou,
  classificou, conferiu a composição, encontrou uma palavra difícil, reviu a
  linha, fixou o gabarito, marcou nomes e datas, registou hipótese), contando
  alvos distintos. O Vinho recebe destaque com o motivo exposto.
- `GET /api/credits/mine`: «Onde minha contribuição foi usada» (visão geral).
- Contextualizar mostra «Autoria e créditos» e «Ver na vila». A missão agrupa os
  passos em Segmentar e Contextualizar e mostra a Vila como recompensa.
- Em aberto (decisão n.º 15 do escopo): fórmula de destaque por freguesia e
  número de pessoas liberadas por marco.

## Treino (STV-08)

Prévia (`/api/training/preview`), estatísticas e exportador usam a mesma regra
(`core/training_sources.is_training_eligible`): texto integral e geometria com
peso 10, polígono e imagem utilizáveis. A prévia informa quantas linhas ficam de
fora e porquê; o manifesto regista a versão exportada de cada linha.

## Curadoria do treino (administração)

API `app/backend/app/api/curation.py` (regra em `core/curation.py`) e tela
`/curadoria` (`pages/CurationPage.tsx`), com atalho no Treino HTR e no editor.

- Pontos de cada alvo contra o limiar 10: área (contorno e função), linha
  (contorno e texto integral na versão corrente) e palavra (contorno e leitura
  da ocorrência). Estados: pronta, perto (≥ 5 nas duas medidas), abaixo e
  devolvida.
- Resumo do livro por camada e por página; mapa da página com os contornos
  coloridos pelo estado; lista com o recorte da imagem de cada item.
- A administração aprova («conferido, pronto para o treino») ou devolve (com o
  motivo) a versão vista. Se o contorno ou o texto mudar, a decisão caduca. A
  linha devolvida sai da prévia e do exportador (motivo «devolvida pela
  administração») até ser revista.
- Linha pronta segue a regra da migração 059: linha e versão verificadas e texto
  com peso 10, contorno com peso 10 e imagem recuperável.
- No editor, a administração vê os pontos do item selecionado e decide ali.

## Migração 059

`supabase/migrations/059_weighted_stage_review.sql` (aplicar automaticamente
pelo agente responsável e verificar via API, conforme `AGENTS.md`):

- retira a restrição única por (versão, conta, decisão) para guardar cada mudança
  de decisão; vale a mais recente;
- gatilho `enforce_line_verification_evidence` com soma ponderada ≥ 10 na versão
  corrente;
- vista `v_training_lines` com a mesma regra e a coluna `transcription_id`;
- índice `workspace_changes (page_id, id)`.

Consulta de 03/12/2026: 12 votos de linha, todos com peso; com a regra ponderada
a vista mantém as mesmas 3 linhas. Sem a 059 o app funciona; o banco só recusa
validar uma linha com dúvida sem duas confirmações distintas, e o app avisa.

## Verificação

- `tests/test_contribution_stages.py` (14 testes): «pedra → Pedro» só na segunda
  ocorrência; cinco Videiras validam a palavra; 9, 10 e 11 pontos; dois Cachos
  validam a linha; gabarito do Vinho; dúvida retira o voto; Contextualizar
  bloqueado até a última linha; campos por nível; classificação Cacho e
  continuidade Vinho; conflito de versão.
- Suite completa: 355 testes, 353 a passar (as 2 falhas de paleografia já
  existiam). Typecheck (`npx tsc --noEmit -p tsconfig.app.json`) e
  `npx vite build` sem erros.
- Falta: percurso visual com contas Videira, Cacho e Vinho (roteiro de aceite do
  documento de referência).
