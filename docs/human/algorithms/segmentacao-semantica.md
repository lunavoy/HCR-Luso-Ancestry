# Segmentação e interpretação semântica documental

## Vocabulário: área, registro paroquial e sub-área — 04/12/2026

Prevalece sobre o que estiver escrito abaixo.

- **Área**: qualquer polígono com limite próprio na página. A interface diz
  «área», nunca «região». No banco a tabela continua `regions` e o campo
  `region_type` guarda a **função** da área.
- **Registro paroquial**: a área inteira de um batismo, casamento ou óbito
  (função `record`). O tipo vem dos metadados do livro («Batismos de …») e não
  se repete na imagem nem no painel. A área inteira define o registro
  (`record_id`); se ele começou noutra página, aponta-se o mesmo registro.
- **Sub-área**: parte do registro com contorno próprio: parágrafo principal
  (`main_text`), número, título, assinatura, selo, notas. Liga-se ao registro
  por escolha explícita de `record_id`; estar dentro da área inteira só sugere
  a opção no painel, nunca decide.
- Um registro paroquial só existe com um **parágrafo principal**, onde estão o
  nome, a data e o local.
- **Área sem classificação** (`unclassified` ou vazia): ainda sem função.
- Número, cabeçalho e anotação da página, e capa, nota prefacial e metadados do
  livro, ficam sem vínculo a registro. Termo de abertura, de encerramento e
  índice são unidades do próprio livro.
- **Videira**: na camada Áreas vê só os registros paroquiais e as áreas sem
  função (o servidor filtra; a administração vê o mesmo com «Ver como
  Videira»). Sub-áreas e partes da página ou do livro ficam para o Cacho.

## Contrato atual do painel Segmentar — 26/11/2026

O painel `SegmentationPanel` trata **somente de geometria**, em três passagens
por todo o livro: Áreas, Linhas e Palavras. Cada passagem mostra apenas sua
camada, incluindo áreas legadas com pai físico e pontuação na de palavras.
Na passagem de áreas, cada item é apresentado como um bloco de palavras que
fazem sentido em conjunto. Não se cria uma hierarquia de sub-áreas por
contenção do desenho nem se pede que o usuário a organize. A divisão em
sub-áreas e a definição do significado ficam para a classificação.
Vínculos físicos já existentes são preservados, sem impor agrupamentos novos.
Não pede tipos, eventos, nomes, datas, locais ou continuidade para confirmar.
Os fluxos de classificação e composição descritos mais abaixo são separados e
permanecem como base para uma etapa futura; seus dados não são apagados.

As decisões são pessoais: Para revisar, Confirmado e Incerto. Editar o contorno
reabre sua conferência; confirmar ou marcar incerteza salva e seleciona o próximo
item pendente **da mesma imagem**. As setas também ficam na imagem atual.
Excluir a última área ou confirmar o lote de exclusões nunca muda de imagem.
Somente **Concluir página** registra o marco e leva à imagem seguinte, em ordem,
sem pular imagens. O atalho explícito **Ir para a próxima pendência**, junto
ao progresso, seleciona o próximo item Para revisar da camada ativa, na ordem
do livro, voltando ao início quando chega ao fim. Exibe a página e o item de
destino, não confirma itens nem salva por conta própria. A proteção de
rascunho continua antes de mudar de imagem. Com todos os itens resolvidos,
o atalho leva a páginas que ainda precisam de Concluir página. O painel
libera Concluir etapa após todos os itens estarem
resolvidos e todas as páginas terem sido concluídas explicitamente, inclusive
as vazias. Uma mudança de geometria invalida os
marcos da passagem afetada e das posteriores. A conclusão da segmentação não
equivale à revisão da transcrição nem à validação do registro documental.

**Confirmar todas da imagem** está disponível nas três passagens e abrange
somente os contornos da camada ativa na imagem atual, incluindo os que ficam
fora do zoom. O pop-up informa a quantidade/camada, pede que a pessoa ateste
ter conferido tudo e avisa quando substituirá Incerto por Confirmado. Cancelar
não salva nem confirma. Aceitar salva um lote de alterações geométricas, se
houver, e registra todas as decisões pessoais em uma única inserção auditável
com `confirmation_mode: page`. O backend confere a lista inteira de IDs e
geometrias antes da inserção; mudança concorrente rejeita o lote sem votos
parciais. Repetir a operação não duplica votos já confirmados. A imagem fica
aberta, sem concluir página/etapa nem confirmar camadas ocultas ou transcrições.

Os pop-ups `SegmentationIntro` têm três páginas por passagem, os mesmos nomes
das ações do painel, Voltar/Próximo/Começar e Não mostrar novamente por usuário
e passagem. A ajuda reabre as instruções. Os controles principais ficam fora da
área rolável; só a lista recolhível e mensagens secundárias rolam.
Na introdução de Áreas, orientamos a não deixar palavras sem área: agrupar
com o bloco relacionado ou criar uma área própria quando o trecho tiver
sentido separado, sem juntar textos sem relação. Em dúvida, marcar Incerto.
Na passagem Linhas, Adicionar linha (painel ou barra de ferramentas) reutiliza
o traçado de baseline com dois cliques, início e fim. A faixa poligonal é
gerada automaticamente pela ferramenta existente. Enquanto falta o segundo
clique, as confirmações ficam bloqueadas; Escape cancela o traçado. Novas
linhas permanecem no rascunho até a confirmação, como as demais geometrias.
Durante a edição de vértices/baseline, a anotação selecionada recebe prioridade
de desenho e de interação no canvas. Outras marcações não interceptam seus
pontos nem trocam a seleção por clique, duplo clique ou menu de contexto.
Selecionar (V), a lista lateral ou uma ação explícita de navegação permitem
trocar de item; isso não confirma nem salva automaticamente no servidor.

Persistência: reutiliza a tabela auditável `workspace_changes` da migração 025;
não exige nova migração. Entradas com `kind: segmentation` distinguem decisões,
edições/criações/exclusões de geometria e marcos de página/etapa. O usuário vem
da sessão autenticada, e data/hora vêm do banco. Decisões guardam a geometria e
sua assinatura; edições guardam antes/depois. A geometria inclui contorno,
baseline de linhas e pai físico, mas exclui classificação e conteúdo textual.
O carregamento inicial percorre o livro; atualizações após edição consultam só
a camada ativa da página atual, uma vez por lote alterado. As transições de
salvamento não disparam consultas extras. Confirmar sem alterações só registra
a decisão; Concluir página usa resposta compacta, sem reler o livro inteiro
antes e depois. Cliques simultâneos são bloqueados no cliente, e repetir a
mesma decisão ou marco não insere outro evento no backend. Ajustes, criações
e exclusões de contornos ficam no rascunho:
não enviam uma gravação por vértice nem por exclusão. Confirmar envia todas as
alterações pendentes da página em um único lote e depois registra a decisão.
Excluir retira a marcação da tela e permite desfazer antes desse envio. Mesmo
se a última marcação for excluída, Confirmar continua disponível para salvar
o lote. Navegar entre itens não dispara salvamento; ao sair de uma página com
pendências, a proteção de rascunho solicita uma decisão. Não tenho certeza e
os comandos explícitos de salvar/concluir também guardam as alterações.
Recuperação local e proteção de versões continuam.

Treinamento: é necessário que **três usuários diferentes confirmem exatamente a
geometria atual**. Repetir confirmações não aumenta o quórum. Incerto não é um
voto de confirmação. Alterar a geometria invalida votos antigos; o progresso
pessoal resolvido pode incluir incertezas, mas não confere elegibilidade ao
treino. O preview e o exportador oficial HTR também exigem esse quórum, além
dos critérios já existentes para transcrição humana validada, texto e imagem.
O quórum de transcrição da 038 continua independente. Isso não inicia fine-tuning
nem altera pesos do Kraken. Exportações brutas para inspeção não equivalem a um
conjunto de treino aprovado. O painel não exibe consenso nem pontos.

Linhas preservadas após excluir uma área podem precisar de um contêiner
técnico porque `lines.region_id` é obrigatório. Esse contêiner tem
`source_xml_id = __htr_orphan_lines__`, identidade estável e nunca é mostrado,
confirmado como área ou contado como contorno de página. Não atribui vínculo
documental e não cria uma caixa de página inteira para o treinador revisar.

Ganchos preservados: classificação de áreas; checklist de batismo com nome,
data e local (incluindo confirmação explícita de origem nos metadados do livro);
recompensas no slot oculto `segmentation-rewards`. A confirmação em massa é
por camada/imagem, com atestação explícita antes de registrar o lote.

Verificação: `scripts/check-segmentation-panel.mjs` percorre as três passagens,
conclusão explícita de páginas, teclado, incertezas, vazios e telas de notebook;
`scripts/check-segmentation-batching.mjs` cobre edição/criação/exclusão em lote,
falhas de salvamento/conclusão e exclusão de todas as áreas sem mudar de imagem;
`scripts/check-segmentation-bulk.py` confere os lotes das três camadas no banco
real em um livro temporário, sem duplicar votos nem validar transcrições;
`tests/test_segmentation.py` cobre autoria, geometria, marcos e quórum;
`scripts/check-segmentation-persistence.py` verifica persistência em um livro
temporário e limpa exclusivamente os registros de teste.

## Princípio e modelo

Uma área visual não equivale a uma unidade documental. Uma unidade pode
abranger várias áreas independentes e várias páginas. A associação nunca
deve fundir polígonos, linhas ou palavras, nem alterar sua ordem de leitura
ou localização física.

`records` representa a unidade documental; `regions` representa cada área
física; `regions.record_id` representa o vínculo semântico opcional.
`parent_id` expressa hierarquia física, não pertencimento documental.
`capture_id` conserva a localização e `fragment_order` permite registrar a
ordem documental independentemente da ordem física. `continues_region_id`
identifica uma continuação física; a identidade documental permanece em
`record_id` entre páginas.

## Tipologias e componentes

Cada unidade possui tipologia própria: `baptism_record`, `marriage_record`,
`death_record`, `opening_term`, `closing_term` ou `book_index`.
Por compatibilidade com o conteúdo estruturado existente, a API aceita os
três primeiros nomes e persiste respectivamente `baptism`, `marriage` e
`death`. O frontend usa esses códigos compatíveis. `term`, `index` e `other`
continuam disponíveis para dados legados ou classificação pendente.

O corpo essencial de um registro genealógico deve ser classificado como
`main_text`. Pode ocupar mais de uma área. Rascunhos incompletos podem ser
salvos; marcar a unidade como verificada exige pelo menos um `main_text`,
considerando também as outras páginas.

Componentes complementares mantêm áreas próprias: `record_number`,
`heading`, `signature`, `seal`, `marginal_note`, `annotation` e
`date_annotation`. Somente uma associação explícita confirma pertencimento.

Componentes de página: `page_number`, `folio_number`, `page_heading` e
`page_annotation`. Componentes gerais do livro: `cover_title` e
`book_metadata`. Permanecem sem vínculo a um registro individual.
`opening_term`, `closing_term` e `book_index` podem classificar tanto a
unidade do livro quanto a área que a representa: neste caso, o vínculo
deve apontar para uma unidade do mesmo tipo, nunca para um assento vizinho.
Rótulos legados (`header`, `margin_note`, etc.) não são convertidos sem revisão.

## Perícia (exame do documento físico)

Danos, manchas, rasuras, furos, margens, pautado, escrita do outro lado,
marcas d’água e marcas da digitalização **não são áreas**. Pertencem à
Perícia, etapa própria do nível Vinho (`/pericia`, API `/api/pericia`,
migração `047_pericia.sql`):

- `page_examinations`: uma linha por imagem — o que a imagem mostra
  (`layout`), cada face visível (`faces`: frente/verso, tipo de folha como
  capa, guarda, folha de anotação, papel solto, documento inserido), suporte,
  conservação, impacto na leitura, validade do documento e qualidade da
  digitalização. Revisão otimista; qualquer alteração exige nova validação.
- `page_examination_marks`: polígonos das características físicas, no mesmo
  espaço de pixels das áreas. Nunca recebem linhas nem `record_id`.
- `page_examination_history`: histórico de criação, edição, validação e exclusão.

A segmentação recusa os antigos códigos físicos de área
(`LEGACY_PHYSICAL_REGION_TYPES`). Frente/verso e tipo de folha não se deduzem
da posição na imagem nem do número do ficheiro.

## Operações separadas

1. Detectar áreas físicas, linhas e palavras, preservando suas geometrias.
2. Classificar semanticamente as áreas, sem criar unidades por distância.
3. Associar explicitamente as áreas à unidade correspondente, quando houver
   evidência suficiente; caso contrário, manter `record_id` vazio.
4. Validar a composição documental antes do salvamento e da confirmação.

Não criar registros pelo espaçamento vertical das linhas. Proximidade,
contenção de um centroide e ausência de divisórias não são evidência de
continuidade documental. O final de um registro não pertence ao início do
seguinte. A associação não depende da existência de uma área envolvente.

## Contrato de edição

Os textos de ajuda compartilhados do editor ficam em
`app/frontend/src/components/annotations/DocumentSemanticsHelp.tsx`.
Na interface, “Marcar um trecho” cria um contorno independente e “Marcar
parte de um trecho” permite escolher a área maior que contém a parte.
Essas ações descrevem a marcação na imagem, nunca uma unidade documental completa. Uma área com pai físico continua
independente geometricamente; a hierarquia não é obrigatória para um
componente adicional. A árvore de anotações representa somente essa
hierarquia física e exibe o vínculo documental separadamente.

O aviso do fluxo conta unidades genealógicas distintas sem `main_text`
vinculado na página aberta, incluindo batismos, casamentos e óbitos.
É um aviso local: a validação do backend considera também as demais páginas.

Na aba Anotações, o seletor “Registro ao qual este trecho pertence” vincula ou desvincula uma
área, inclusive a uma unidade de outra página do mesmo livro. Ao criar
uma sub-área e escolher explicitamente um pai vinculado, o editor copia
esse vínculo inicial para revisão. O backend nunca o deduz de `parent_id`.
Omitir `record_id` no payload conserva um vínculo anterior; enviar `null`
remove o vínculo. O GET devolve o vínculo de cada área para o próximo save.

Áreas legadas de tipo `record` continuam editáveis individualmente. A
leitura não sintetiza molduras a partir da união das linhas. Cada fragmento
físico é devolvido, mesmo quando vários compartilham a mesma unidade na
mesma página. Vínculos legados não são apagados em lote: sua origem pode
exigir revisão humana.

## Implantação e verificação

O agente que implementar alterações que dependam de
`supabase/migrations/026_document_semantics.sql` aplica a migration
automaticamente e verifica pela API os novos tipos, conforme `AGENTS.md`.
A migração acrescenta vocabulário sem reescrever áreas ou registros. Depois,
salvar e recarregar componentes vinculados e sem vínculo, e testar uma
continuação entre páginas. Sem acesso ao projeto Supabase, registrar o bloqueio
em vez de orientar aplicação manual.

Casos de aceitação: dois registros adjacentes permanecem distintos; uma
nota externa ao polígono pode ser vinculada explicitamente; número de
página não é associado ao assento; nota sem evidência permanece solta;
desvincular não altera geometria; vários fragmentos na mesma página são
preservados; um `main_text` em outra página satisfaz a composição da unidade.


## Fluxo guiado das áreas (2026-11-24)

O painel Etapas separa três tarefas: (1) segmentação estimada pela IA;
(2) revisão das áreas em todas as páginas do livro; (3) mapeamento dos
componentes e associação documental. Nas duas tarefas humanas o canvas oculta
linhas e palavras sem apagá-las. A aba Escrita permite acessar o trabalho de
transcrição separadamente; confirmar áreas não valida textos nem dados.

Uma página da segunda tarefa só é confirmada após classificar suas áreas e
salvar as alterações. A terceira tarefa permanece bloqueada enquanto houver
páginas sem revisão das áreas no livro. Páginas sem conteúdo exigem confirmação
explícita, após a segmentação. Não inferimos conclusão por abrir uma página.

Na terceira tarefa, todo batismo/casamento/óbito exige área `main_text` vinculada
por `record_id`, inclusive quando o texto continua em outra página. O revisor
confirma visualmente no texto principal o nome da pessoa, a data e o local do
evento. Isso é uma atestação humana de presença na fonte, não extração automática
nem validação dos campos estruturados. Informações ausentes ou ilegíveis mantêm
a revisão pendente; rascunhos incompletos continuam salváveis. Assinaturas,
selos, números e notas são complementares e preservam geometrias próprias.

Preferir quatro vértices para áreas de aspecto retangular/paragrafado. Três
são adequados quando representam bem a área. Mais de quatro gera orientação
para revisão, sem cortar conteúdo ou simplificar automaticamente. A orientação
não se aplica como limite às linhas, palavras e glifos.

Os marcos são compartilhados no livro e registram quem confirmou e quando.
Requerem `supabase/migrations/042_region_workflow.sql`, aplicada e verificada
automaticamente pelo agente responsável, conforme `AGENTS.md`.
Sem essa migração o usuário pode editar/salvar as áreas, mas não há confirmação
persistida nem desbloqueio simulado da etapa seguinte. A tabela usa RLS sem
acesso direto de clientes; a API exige
autenticação e acesso ao workspace, valida o livro e não aceita autor informado
pelo cliente.

O primeiro marco guarda as geometrias revistas: resegmentação, remoção ou mudança
nesses contornos pede nova revisão. Componentes independentes adicionados depois
não apagam a primeira passagem. O segundo marco acompanha toda a composição da
página; alterações de geometria, classificação ou vínculo invalidam essa
confirmação. A ausência posterior de texto principal em outra página também
reabre a conferência. Alterar apenas uma transcrição não invalida o marco de
áreas. A API consulta áreas do livro, sem carregar todas as linhas/palavras.

A coordenação de gravações utiliza a trava de salvamento/segmentação da instância
atual do backend. A implantação em múltiplos workers exigirá transações/travas
no banco para garantir confirmação atômica frente a edições simultâneas.

Verificação local: `tests/test_region_workflow.py` e
`scripts/check-region-workflow.mjs` cobrem bloqueio por livro, salvamento antes
do marco, classificações, vínculos explícitos, continuação, três fatos,
rascunhos, assinaturas obsoletas e orientação geométrica. O agente responsável
deve aplicar automaticamente a migration se ainda pendente e verificar com duas
contas e um livro real no Supabase antes de concluir a alteração.


### Introdução e foco da primeira passagem

A primeira abertura de um livro mostra uma introdução central em duas telas:
primeiro o objetivo da revisão, depois o significado de segmentar e as regras
básicas. Ao concluir ou pular, o navegador lembra a escolha por conta e livro.
Não reaparece a cada página nem a cada abertura; “Como funciona” permite reler.
Essa preferência é local, sem alterar marcos de revisão ou enviar confirmações.

Na primeira passagem, tanto o canvas quanto a lista lateral mostram somente
áreas gerais independentes. Texto principal, números, assinaturas, selos,
notas e outras sub-áreas ficam para a passagem de componentes, junto às
linhas e palavras que já estavam ocultas. Nada é removido do payload salvo.
Os marcos da primeira passagem cobrem somente as geometrias dessas áreas
gerais; o marco de componentes cobre a composição completa. Uma página sem
áreas gerais exige confirmação explícita dessa condição.

O painel lateral mantém tarefa atual, progresso, seleção, classificação e
botões de ação; os textos didáticos ficam na introdução. A aba Escrita e a
passagem de componentes continuam dando acesso às demais marcações.


## Revisão sequencial e continuidade visual (25/11/2026)

A primeira passagem possui uma fila de áreas gerais: imagem em ordem digital,
depois ordem de leitura e ID como desempate. Selecionar para inspecionar é livre,
mas confirmar fora da próxima pendente é rejeitado pela API. Cada área exige
classificação e decisões explícitas: começa aqui ou vem de outra parte; termina
aqui ou continua. “Confirmar área e avançar” salva a geometria antes da atestação,
centraliza a próxima área e, ao terminar a imagem, conclui o marco da página e
avança. Falha ao salvar/confirmar mantém a área atual e não inventa confirmação.
“Salvar progresso e parar” permite pendência e pausa a fila. Abrir o livro não
confirma áreas. Esta atestação geométrica não valida a transcrição do texto.

Contorno completo: sem continuidade. Tracejado superior: vem de outra parte.
Tracejado inferior: continua. Tracejado nas duas bordas: parte intermediária.
Segmentos são escolhidos no polígono real pela altura média de suas arestas;
não substituímos geometrias por retângulos. Cor e espessura de seleção continuam
visíveis. Rótulos “Vem da imagem N” e “Continua na imagem N” são clicáveis; botões
HTML equivalentes tornam a navegação acessível por teclado. A mesma imagem pode
conter duas partes. Cadeias podem ter mais de duas imagens. Sem destino escolhido,
a direção aparece como pendente: pode ser salva, mas não concluída.

`043_region_review_sequence.sql` acrescenta `region_continuations`,
`region_review_steps`, `region_review_history` e a RPC transacional
`save_region_review`. O agente aplica e verifica essa migration automaticamente,
conforme `AGENTS.md`.
A migração copia somente vínculos legados explícitos, abortando diante de
bifurcações/ciclos/incompatibilidades; não usa posição nem contenção para inferir
pertencimento. O vínculo é de continuidade física. `record_id` continua sendo a
associação documental explícita, a resolver na composição. Não criamos uma unidade
nem fundimos registros automaticamente só por vincular duas áreas ainda sem unidade.

O visualizador também lê registros antigos cujos trechos já compartilham
`regions.record_id`. Na ausência de um vínculo direcionado, o backend usa a
ordem documental de `fragment_order` quando ela é completa e única. Para
registros sem essa ordem, usa a ordem digital se cada página tem apenas uma
área inteira do registro. Ligações explícitas e decisões de início ou fim têm
prioridade. `fragment_role` pode indicar uma origem pendente. `GET
/api/region-reviews/documents/{document_id}` devolve os trechos anterior e
seguinte. Ao salvar uma alteração, a RPC grava o vínculo ou a decisão de
início/fim, preservando a associação documental.

A RPC serializa mudanças no grafo e bloqueia as áreas envolvidas. Verifica:
mesmo livro/tipo, unidades compatíveis quando ambas conhecidas, ausência de ciclo,
sem origem/destino duplicado e sem substituição implícita de outra ligação. Uma
ligação atualiza os dois lados na leitura, sem exigir que o usuário desenhe o
tracejado duas vezes. Alterar o grafo invalida atestações dos vizinhos afetados.
Excluir um destino transforma a continuidade restante em pendência; alterações de
geometria/classificação/vínculo documental invalidam a confirmação. A geometria
é comparada ao snapshot dentro da transação. O ator sempre vem da sessão.

A ordem da fila é reavaliada antes de confirmar; duas contas simultâneas podem
receber a mesma pendência. A transação impede grafos incompatíveis; a leitura dos
marcos de página continua sujeita às limitações de concorrência já documentadas.
Não há quórum entre revisores nessa atestação individual: não confundir com acurácia
medida ou consenso independente para publicação de datasets.

Sem a 043, o painel informa a ativação pendente e não simula confirmações. Nenhuma
migração remota foi aplicada automaticamente. SQL e PL/pgSQL passaram por análise
sintática; falta aceite no banco real após aplicação: testar três imagens, duas
partes na mesma imagem, ciclos, bifurcações, remoção de destino e duas contas
concorrentes. Testes locais de API e navegador estão em `test_region_reviews.py`
e `check-region-sequence.mjs`; o navegador usa API simulada, sem editar o acervo.


## Orientação para colaborador iniciante — Tinhela, 1903

A introdução agora possui quatro passos: objetivo, anatomia de um registro,
contornos corretos/incorretos e continuidade. O exemplo Tinhela/1903 é didático
fictício, rotulado como tal. O cabeçalho usa o livro realmente aberto; não escreve
Tinhela nos metadados de outros livros. O tipo `main_text` aparece explicado como
“parágrafo principal”/“texto principal”. Componentes de página e do livro não são
sub-áreas obrigatórias de um batismo.

A primeira passagem oferece classificar explicitamente uma área como Registro
de Batismo/Casamento/Óbito, mantendo o registro como rascunho até a composição.
O botão “Sinalizar continuação de área” explica os três sentidos possíveis.
Se não houver parte do mesmo tipo, o sistema orienta a classificá-la antes ou
salvar uma pendência. Não escolhe um vizinho automaticamente. Exclusão tem
confirmação, preserva os pixels e permite desfazer; a fila aguarda a exclusão
ser salva antes de tratá-la como ausência efetiva no servidor.

Por decisão explícita da usuária, a confirmação de local admite `place_source`
igual a `text` ou `book_metadata`. A fonte padrão é o texto. Ao escolher metadados,
o usuário precisa marcar a confirmação novamente; o frontend envia a paróquia
exibida e o backend verifica a paróquia atual do livro. O marco salva
`place_context` com livro, paróquia, concelho e distrito. Paróquia ausente ou
alterada impede a confirmação. Uma alteração posterior desse contexto reabre
a conferência dos componentes, sem reescrever o contexto já registrado.
Isso não é uma afirmação de que a paróquia está escrita no parágrafo principal:
é uma origem documental distinta. Nome e data continuam exigindo leitura da
fonte; exceção de local explícita deve ser conferida no texto. Nada é preenchido
como evento validado apenas por importar um livro.

O JSON `event_facts` da 042 já comporta a origem: não há nova migração para esse
acréscimo. As confirmações individuais/continuidade ainda dependem da 043.


## Esclarecimentos: unidade, texto principal e incerteza

Não existe número fixo de registros por imagem: a amostra de treino tem em geral
2–3, mas isso não é um parâmetro para cortar páginas. Um polígono deve corresponder
a uma área física, nunca juntar automaticamente eventos para preencher a imagem.
Um contorno que ocupa quase a imagem toda gera orientação de conferência, não
corte automático nem rejeição de termos/áreas realmente extensos.

É possível identificar uma unidade documental por um único `main_text`: a ação
“Este contorno é só o parágrafo principal” cria o registro em rascunho e conserva
esse contorno como sua área principal. Não cria uma segunda geometria sobreposta
nem uma moldura para a página. `record_id` permanece a identidade documental;
área e registro continuam entidades diferentes. Sem moldura envolvente na mesma
imagem, esse texto principal vinculado participa da primeira passagem; com moldura,
os componentes continuam na passagem própria.

Acrescentar Área e Acrescentar Sub-área são ações distintas. Uma Anotação
Lateral usa `marginal_note`; o usuário escolhe explicitamente a área maior e o
registro associado quando houver evidência. Paralelismo ou proximidade não criam
vínculo. A mesma regra vale para título, número e assinatura.

A decisão `uncertain` é persistida pela migration 044 em
`region_review_steps`, com histórico pela RPC `save_region_decision`. Uma área
incerta não conta como verificada e não satisfaz a confirmação final da página.
A fila pula a área para permitir trabalhar nas demais e oferece revisitá-la.
Alterar o snapshot reabre sua inspeção. Não se completa a validação do livro
silenciosamente com pendências. A RPC anterior da 043 continua compatível;
a ação de incerteza só é habilitada efetivamente após a aplicação da 044 pelo
agente responsável e sua verificação via API.

O seletor de continuidade oferece recortes paginados (até seis por vez), além
dos identificadores por imagem/área. Falha de imagem não impede a identificação
textual. Se a outra parte não existe, salvar pendente, abrir a imagem, criar e
classificar a área e voltar para vinculá-la. A primeira passagem inteira não
exige transcrever todas as linhas; dados do evento são conferidos separadamente.

Essas instruções não alteram pesos do Kraken. O modelo atual ainda faz uma
estimativa de áreas; detecção semântica de eventos exige dados rotulados e treino
específico. Nenhum heurístico força dois ou três registros por página nem cria
unidades documentais automaticamente. Desde 06/12/2026 o espaço vertical, o recuo
e as anotações à margem são usados só para **sugerir áreas sem função** (ver
«Ajustes da IA sem fine-tuning» abaixo); a unidade continua sendo criada e
associada por uma pessoa.


| Conceito | Função |
|---|---|
| Página/imagem | Unidade física digitalizada |
| Área | Agrupamento espacial de conteúdo relacionado, com geometria própria |
| Sub-área | Elemento interno de uma área, com contorno independente |
| Registro paroquial | Unidade documental que representa um evento |
| Parágrafo principal | Conteúdo textual principal (`main_text`) do registro |
| Continuação | Relação explícita entre partes da mesma unidade, em imagens diferentes ou na mesma imagem |

Na interface, `marginal_note` recebe o nome Anotação Lateral. A classificação de
cada área é livre em quantidade; 2–3 é característica da amostra, não meta ou
limite do treinador. O treino não deve recompensar um número artificial de polígonos.
Separar sempre validação espacial (geometria) e existência documental (evento e
informações essenciais). O atalho de parágrafo principal não dispensa a segunda.

## Ajustes da IA sem fine-tuning — 06/12/2026

Decisão: com poucos dados validados, a IA melhora primeiro **em volta** do
Kraken (onde ela lê e o que faz com o resultado), sem mudar os pesos do modelo.
Esses ajustes também produzem dados mais limpos para o fine-tuning futuro do
modelo para registros paroquiais em português de Portugal. Cada passo respeita a
separação detecção → classificação → associação → validação.

**1. Segmentar dentro das áreas desenhadas (detecção).** Áreas desenhadas por
pessoas ou ligadas a um registro viram recortes próprios enviados ao Kraken
(`src/segmentation/crops.py`). Cada pixel pertence à menor área que o contém:
o texto de uma sub-área não reaparece na área maior. O resto da página segue
como um recorte à parte. Linhas de um recorte ficam na área dele e não passam
do contorno; a linha de base fica sempre dentro.

**2. Aparar e dividir linhas pela tinta (detecção).** Uma máscara de tinta
(`src/segmentation/refine.py`) corta as pontas sem escrita e divide a linha num
vão branco maior que ~2,2 alturas de linha (anotação lateral colada ao texto
principal). Pintas isoladas nas pontas não estendem a linha. As palavras vão
para o pedaço onde está o seu centro e o texto da linha é refeito.

**3. Palavras e sinais (detecção).** Vírgula, ponto, hífen e apóstrofo têm
contorno próprio (`token_kind = 'symbol'`); conectores como «e» e «o» são
palavras. Quando o Kraken entrega uma palavra «dias,» com contorno por letra,
ela é separada em «dias» e «,». O texto da linha é montado pela mesma regra no
backend e na interface (`src/segmentation/tokens.py`, `utils/tokens.ts`): o
sinal cola na palavra anterior.

**4. Refazer palavras pelo texto corrigido (detecção, depois da transcrição).**
Na etapa Palavras, o botão «Refazer palavras pelo texto corrigido» pede ao PC
com a IA que localize na imagem cada palavra e sinal do texto já corrigido
(alinhamento forçado com o modelo de leitura, `src/segmentation/align_words.py`).
Só entram linhas com transcrição humana atual e palavras ainda todas automáticas:
palavra ajustada, verificada, anotada ou citada em outro lugar protege a linha
inteira. As palavras novas têm `origin = 'auto_word_split'` e `char_start`/
`char_end`. Exige `064_ai_jobs_align_words.sql` (tipo de trabalho `align_words`
na fila `ai_jobs`), aplicada e verificada automaticamente pelo agente conforme
`AGENTS.md`.

**5. Sugerir uma área por registro (detecção, nunca associação).** No restante
da página, as linhas são agrupadas como numa leitura humana
(`src/segmentation/records.py`, revisto em 07/12/2026):

- *Folhas e colunas:* numa imagem com duas folhas abertas, cada folha é
  tratada à parte (vão vertical sem texto, a dobra do livro). Nenhuma área
  sugerida atravessa esse vão — antes, faixas horizontais cortavam as duas folhas.
- *Margem:* a margem esquerda do texto principal é onde começa a maioria das
  linhas longas. Número e nome à esquerda dela são nota de margem: entram no
  registro e marcam o seu início (o «Nº» pode estar na 1ª ou na 2ª linha do
  registro; escolhe-se a linha com mais sinais de início perto dele).
- *Sinais de início:* nota na margem, espaço maior entre linhas, linha anterior
  curta ou de assinatura recuada, inicial alta (medida na tinta, entre a linha
  de cima e a atual) e recuo. O recuo sozinho não abre registro (a assinatura
  do pároco é recuada).
- *Contorno:* cada área segue o contorno das suas linhas, como o bloco do
  Kraken, sem invadir as vizinhas.

O peso de cada sinal é calibrado pelos registros já associados (`record_id`)
do mesmo livro; sem exemplos suficientes ficam pesos iniciais. Cada grupo vira
uma **área sem função** (`region_type = 'unclassified'`, `origin =
'auto_segmentation'`, `source_xml_id = 'record-proposal-N'`), **sem
`record_id`**, que não invade área desenhada por pessoa. Uma pessoa confirma,
ajusta, classifica como registro paroquial e associa. Não há número fixo de
registros por página. A variável `RECORD_PROPOSALS=0` volta ao bloco único do Kraken.

**Comparar modelos prontos.** `scripts/compare_models.py` mede modelos de leitura
contra as linhas verificadas por pessoas (CER, WER, linhas exatas) e modelos de
segmentação contra páginas com todas as linhas validadas (cobertura, precisão,
F1 com IoU ≥ 0,5). Relatório só com números em `data/processed/model-comparison/`.
Um modelo de segmentação próprio pode ser usado com `KRAKEN_SEG_MODEL`.
Medição inicial (06/12/2026, livro de Tinhela): leitura McCATMuS com CER 38,2% e
WER 85,3% em 120 linhas; segmentação padrão com F1 91,4% em 2 páginas de
referência — poucas páginas, número só indicativo.

Troca do modelo de leitura (06/12/2026), medida em 279 linhas verificadas de
13 páginas: McCATMuS CER 39,8% / WER 87,1%; PP-OCRv6 tiny 28,2% / 74,8%;
small 22,8% / 67,8%; **medium 18,4% / 58,1%** (Zenodo 10.5281/zenodo.21788410,
Apache-2.0). O PC com a IA passa a usar o medium (`KRAKEN_OCR_MODEL` no `.env`,
arquivo em `models/recognition/public/`, fora do git). Segmentação: o modelo
geral novo (10.5281/zenodo.22879549) teve F1 83,9% contra 91,4% do padrão do
Kraken 7.1.1, que continua. O texto lido pelos modelos é gravado na forma
composta (NFC, «ç» e não «c» + cedilha), igual ao texto digitado.

Limites conhecidos: a sugestão de registros supõe notas à margem esquerda de
cada coluna; uma nota muito próxima do texto pode continuar na mesma linha; o
realinhamento só localiza caracteres que o modelo de leitura conhece (letra
acentuada desconhecida é tentada na forma decomposta; um sinal que o modelo não
conhece de todo fica sem contorno e precisa ser desenhado à mão).

## Leitor de letras e retroalimentação — 08/12/2026

Busca (07/12/2026): não há ferramenta pronta que reconheça letra por letra a
partir das linhas corrigidas; Kraken, PyLaia e TrOCR leem a linha inteira. O
caminho usado aqui é o do alinhamento letra a letra (CTC) do próprio Kraken.

Ciclo:

1. A pessoa corrige a linha («João da Silva nasceu...»).
2. O alinhamento forçado acha na imagem o trecho de cada letra do texto
   corrigido (`align(..., level="chars")`); «ã» de modelo NFD («a» + til)
   volta a ser uma letra.
3. Os recortes rotulados treinam o **leitor de letras** (rede pequena na GPU,
   `src/recognition/glyphs/reader.py`, modelo em `models/glyphs/`, fora do git).
4. Em «Refazer palavras e conferir letras» (etapa Palavras), o leitor relê cada
   letra das linhas corrigidas e lista as que ele leu diferente com certeza ≥ 85%
   («o texto diz *p*, o leitor viu *P*»). Nada é alterado automaticamente.
5. A pessoa corrige a linha se for o caso; a correção entra no fine-tuning do
   Kraken e no próximo treino do leitor (passo «glyphs» do treino no worker).

Comando: `.venv\Scripts\python.exe scripts\glyph_reader.py all` (exporta e treina)
e `... check` (relatório só com posições e letras em `data/processed/glyph-checks/`).
Primeiro treino: 10.875 letras de 338 linhas corrigidas, 60 caracteres, acerto de
63,6% na validação (letra isolada, cursiva). Não usa a tabela `glyphs` da
paleografia, que é registro feito à mão pelas pesquisadoras.
