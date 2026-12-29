# Segmentar, Lapidar e Contextualizar

**Especificação de produto e desenvolvimento · Luso Ancestry · 3 de dezembro de 2026**

A administração importa um livro ou uma imagem, inclusive por URL, e aciona a análise inicial. O sistema de reconhecimento de escrita manuscrita (HTR), com o Kraken no fluxo do projeto, propõe áreas, linhas e uma primeira leitura. O colaborador ensina a IA ao mostrar **onde está a escrita, o que está escrito e o que aquilo documenta**. Mesmo uma única palavra que alguém consegue ler já pode melhorar o acervo de exemplos.

Este documento define a experiência a desenvolver. A primeira parte descreve as três etapas do trabalho. A segunda distribui as responsabilidades entre Videira, Cacho e Vinho. As seções seguintes especificam validação, interface, recompensa e critérios de aceite. O inventário ao final indica o que o código local já oferece e o que precisa mudar.

## Parte I · As três etapas

| Aba principal | Pergunta diante do manuscrito | Unidade de trabalho | Resultado |
| --- | --- | --- | --- |
| **Segmentar** | Onde começa e termina cada parte? | Página do livro, com áreas, linhas, palavras e continuações | Geometrias revistas e composição documental explícita. |
| **Lapidar** | Que caracteres a pessoa escreveu aqui? | Registro inteiro, percorrido por linhas e palavras | Transcrição fiel, com as decisões e a versão validada de cada linha. |
| **Contextualizar** | Quem aparece, o que aconteceu, quando e onde? | Registro com todas as linhas de texto validadas | Pessoas, eventos, menções, relações e hipóteses com suas fontes. |

A Vila dos Antepassados é a **recompensa** por esse trabalho. O percurso tem três abas. “Ver na vila” aparece como ação de reconhecimento após o trabalho documental. A perícia do suporte, a comparação de leituras e a marcação de datas são ferramentas dentro das respectivas abas.

### 1. Segmentar · organizar a imagem

**Entrada.** A pessoa abre o livro na página que a IA processou. Vê a imagem e as marcações propostas. Se o processamento ainda estiver em curso, a tela informa o estado. Uma página sem resultado da IA e uma página efetivamente examinada e reconhecida como vazia precisam ter estados distintos.

**Trabalho na aba.** A revisão geométrica percorre três camadas em ordem. Ao mudar de camada, a interface mantém o contexto do livro e identifica a página, o elemento selecionado e as pendências.

1. **Áreas.** Delimitar a área de cada assento e separar os blocos que têm função própria. O exemplo inicial deve mostrar um batismo com parágrafo principal, assinatura e selo, ao lado do começo de outro batismo. Ao ajustar a área geral, a pessoa consegue ver exatamente o que incluiu. Uma anotação na margem pode pertencer àquele assento mesmo ficando fora da área geral.
2. **Linhas.** Conferir o início, o fim e o percurso de cada linha. Um título e a primeira linha do parágrafo podem ocupar a mesma altura, cada um com seu próprio traçado. Letras altas e caudas podem atravessar a faixa vizinha. O recorte deve conservar os traços da escrita que a IA precisará reconhecer.
3. **Palavras e sinais.** Conferir se todas as unidades visíveis têm marcação. Uma palavra de uma letra, como “a”, “e” ou “o”, um hífen ou um traço podem ter ficado de fora. O nível determina se a tarefa é localizar a omissão ou refinar os limites, acentos e sinais.

**Composição documental.** Detectar um contorno, atribuir seu tipo, associá-lo a um registro e validar a composição são quatro operações distintas. Uma área representa uma área física. Um registro é a unidade documental que pode reunir áreas independentes em mais de uma página. A área conserva sua geometria, suas linhas e suas palavras mesmo depois da associação.

| Decisão | Representação esperada |
| --- | --- |
| “Este parágrafo é o texto principal deste batismo.” | Área `main_text` vinculada explicitamente ao registro por `record_id`. Batismos, casamentos e óbitos exigem ao menos um `main_text` para validar a composição, considerando todas as páginas. Uma unidade em rascunho pode estar incompleta. |
| “Esta assinatura está abaixo do texto e pertence ao mesmo assento.” | Área `signature` com linhas, palavras e vínculo próprios. Número, título, selo e anotações recebem o mesmo tratamento de independência. |
| “Este trecho está dentro daquela área.” | `parent_id` descreve o encaixe físico. A associação documental exige evidência e uma escolha explícita de `record_id`. Proximidade, contenção e alinhamento deixam essa decisão em aberto. |
| “O assento continua no verso.” | Identificar os dois fragmentos, sua ordem e o vínculo de continuidade. Associar cada área à unidade correspondente. Preservar a página e o recorte de origem de cada fragmento. |
| “Há um rasgo no papel.” | Registrar a marca física com a ferramenta de Perícia do Vinho. As marcas pertencem à imagem ou face e podem explicar uma dificuldade de leitura. Linhas de texto e vínculo a um assento se aplicam às áreas documentais. |

**Saída.** O aplicativo distingue “concluí minha passagem nesta página”, “a composição deste registro foi conferida” e “este exemplo geométrico atingiu o peso de validação”. Uma dúvida pode encerrar a tarefa pessoal sobre um item e encaminhá-lo à fila de revisão. Ela segue visível como pendência coletiva. A aba Lapidar pode montar o registro assim que houver composição identificada, linhas ordenadas e uma leitura inicial para revisar. A conferência de uma área, por si só, nunca aprova sua transcrição.

**Conservação da imagem.** Preservar identidade da fonte, referência de acesso, página, dimensões, versão ou assinatura da imagem, coordenadas, vínculos e histórico. Para uma fonte remota recuperável, descartar a cópia temporária é opcional. Ao reabrir o livro, verificar a identidade da imagem antes de sobrepor o que foi mapeado. Se a origem mudou ou ficou indisponível, preservar o trabalho e sinalizar o impedimento para conferir o recorte. Concluir a segmentação não dispara exclusão de imagem. [Semântica documental](../algorithms/segmentacao-semantica.md) · [Diretriz de importação](../architecture/importacao-diretriz.md)

### 2. Lapidar · corrigir a leitura da IA

**Entrada.** O cabeçalho identifica o registro, o livro e as páginas envolvidas. A área principal apresenta **todas as linhas do registro**, inclusive as já validadas e as dos componentes textuais associados. Uma assinatura que continua na página seguinte aparece com a indicação de página e um atalho para o recorte. O registro vizinho fica fora dessa leitura.

**Composição da tela.** Manter à vista a sequência de linhas e, na linha selecionada, o recorte ampliável, a proposta original da IA, a leitura humana corrente e as palavras selecionáveis. Selecionar uma palavra no texto destaca a ocorrência correspondente no manuscrito quando houver alinhamento. Duas ocorrências iguais na mesma linha devem ser selecionáveis separadamente. Se faltar o polígono da palavra, permitir selecionar o trecho na versão da linha e registrar a pendência de alinhamento. Se o recorte estiver errado, oferecer retorno ao item em Segmentar, com proteção do rascunho.

**Correção pontual.** A IA escreveu “pedra” e a Videira reconheceu “Pedro”. Ela seleciona aquela ocorrência, compara com a imagem, digita **Pedro** e escolhe **Confirmar palavra**. A tela mostra o antes e o depois e preserva o restante da linha. O servidor registra uma contribuição de peso **2** naquela leitura da palavra. Salvar a correção e confirmá-la no mesmo gesto gera uma única contribuição. Se a pessoa leu a linha inteira, pode percorrê-la palavra por palavra. Se não conseguiu ler nada, pode pular ou marcar dúvida e seguir sem penalidade.

**Correção de linha.** O Cacho usa a ferramenta de correção de linhas no contexto do registro. Ele vê as alterações pontuais já propostas, lê a linha inteira, ajusta as palavras, separações e sinais que reconhece e confirma o texto completo. A alteração de linha conserva a justificativa de revisão. O veredito tem peso **5** sobre aquela versão integral. O Cacho também pode atuar só sobre uma palavra. O botão e a confirmação devem dizer qual dos dois alvos foi escolhido.

**Leitura possível.** Em qualquer nível, a pessoa que hesita entre “Adriana” e a leitura “abelha” da IA pode selecionar a ocorrência, escolher **Sugerir leitura** e registrar “talvez Adriana”, com uma observação opcional sobre o traço que reconheceu. A proposta entra na comparação do Vinho com o recorte e a versão de origem. O texto vigente e o peso confirmado só mudam mediante uma decisão explícita sobre a leitura.

**Gabarito.** O Vinho vê o manuscrito, a leitura da IA, a versão corrente, as versões anteriores, as sugestões para trechos difíceis e as justificativas. Precisa conseguir comparar duas leituras no mesmo recorte, com diferenças de letras, maiúsculas, espaços, acentos e pontuação visíveis. Pode reler a página e os fragmentos vizinhos quantas vezes precisar. Escolhe, combina ou redige a leitura que o manuscrito sustenta, revisa a pontuação e aciona **Fixar gabarito da linha**. O gabarito identifica versão, responsável e data. Seu peso **10** basta para validar essa linha. Quando a fonte não permite decidir, o Vinho pode manter a dúvida e preservar as alternativas.

**Fidelidade à fonte.** Se o documento diz “anno”, “mez” ou “Jayme”, a transcrição conserva exatamente essas formas. Isso vale para pontuação, acentos, maiúsculas e abreviaturas visíveis. O editor preserva espaços e sinais na comparação e desativa correções ortográficas automáticas. Uma expansão, forma moderna para busca ou data normalizada pode existir em campo próprio de Contextualizar. O texto literal continua disponível para revisão e treino.

**Saída.** A aba informa quantas linhas do registro já têm uma versão integral validada e quais faltam, com acesso à primeira pendência. Uma palavra validada oferece evidência para ler a linha. O registro fica pronto para Contextualizar quando **todas as suas linhas textuais** tiverem a versão corrente validada, inclusive nas continuações. Um assento com texto principal e nenhuma linha detectada volta à fila de segmentação. Uma linha ilegível continua pendente para o coletivo. Um selo sem escrita pode integrar a composição sem gerar uma linha fictícia.

### 3. Contextualizar · transformar leituras em informação histórica

**Entrada.** Abrir o texto lapidado, em ordem documental, ao lado da ficha do evento e dos participantes. Selecionar um trecho permite atribuir um significado permitido ao nível da conta. O caminho inverso também é obrigatório. Ao clicar em um campo da ficha, a pessoa volta ao texto e à imagem que o sustentam.

| Nível | Operação sobre o registro | Exemplo de evidência e resultado |
| --- | --- | --- |
| **Videira** | Marcar os nomes das pessoas mencionadas, a data do evento, a data de nascimento quando declarada e o local de realização. | Selecionar o nome do batizado e os demais nomes legíveis. Distinguir “nasceu a 4” de “foi batizado a 7”. Confirmar a paróquia no trecho ou selecionar a paróquia identificada nos metadados do livro. |
| **Cacho** | Identificar outras datas e seu significado, os papéis no evento, parentescos declarados, residência, ocupação e autoria de assinaturas. | Relacionar padrinho e madrinha ao batismo. Vincular pais, avós, tios, primos, irmãos ou gêmeos às pessoas corretas quando o texto os declara. Marcar uma data posterior e o motivo da espera se constarem no assento. Ligar uma assinatura à pessoa já identificada e conferir a evidência. |
| **Vinho** | Formular e revisar hipóteses históricas que exigem cruzar indícios. Registrar fundamento, alternativas, local e período quando pertinentes. | Uma madrinha com o mesmo sobrenome pode ser tia ou avó. Guardar as duas possibilidades e o indício que motivou a hipótese. Uma referência à Rua das Videiras em Tinhela pode sustentar uma reconstrução aproximada da moradia na vila. |

**Regras de leitura.** A inicial maiúscula ajuda a localizar nomes. A confirmação exige leitura do trecho e deve aceitar grafias ou capitalizações inesperadas. Conservar a data como foi escrita e registrar dia, mês e ano normalizados apenas na precisão sustentada pela fonte. Uma data de nascimento não preenche a data do batismo. Um intervalo entre as datas não comprova o motivo da espera.

**Origem do local.** Em um batismo da paróquia de Nossa Senhora de Assunção de Tinhela, registrar se o local veio do texto (`place_source = text`) ou dos metadados conferidos do livro (`place_source = book_metadata`). Um local excepcional mencionado no assento merece conferência própria. A residência da família exige evidência específica. Uma casinha ilustrada na Rua das Videiras deve indicar se a localização é aproximada e quais elementos sustentam a reconstrução.

**Origem de cada afirmação.** Guardar o registro, a versão da linha, a ocorrência ou o intervalo de palavras/caracteres, o trecho literal, o campo atribuído e o autor. Uma identificação por metadados aponta para o livro e o valor conferido. Uma hipótese aponta para suas evidências, autor, interpretação, alternativas e estado de revisão. Uma assinatura preserva dois vínculos distintos, o da área com o registro e o do signatário com a pessoa identificada. Homônimos devem poder permanecer distintos.

**Saída.** Uma ficha pode vincular uma pessoa a vários eventos e um evento a vários participantes, sempre com retorno às fontes. Lacunas ficam explícitas. Uma hipótese do Vinho pode receber revisão de especialistas e aparecer identificada como tal na vila. O peso do revisor qualifica a revisão, sem transformar a hipótese em fato documentado ou em exemplo positivo de parentesco.

## Parte II · Níveis da conta e permissões

Os níveis são cumulativos. O nível autenticado define as ferramentas, a instrução inicial e o alcance da decisão. A pessoa de nível avançado pode escolher uma tarefa básica sem assumir que revisou o restante do registro. O papel administrativo continua separado dos três níveis de contribuição.

| Nível e ícone do aplicativo | Segmentar | Lapidar | Contextualizar |
| --- | --- | --- | --- |
| <img src="../../../app/frontend/public/levels/videira.png" width="24" alt="" /> **Videira · peso 2** | Delimita a área geral do assento, separa linhas unidas e identifica palavras ou sinais sem marcação. | Corrige ou confirma cada palavra que consegue ler. Pode percorrer uma linha inteira dessa forma, sinalizar dúvida ou seguir adiante. | Marca nomes, data do evento, nascimento declarado e local do evento. |
| <img src="../../../app/frontend/public/levels/cacho.png" width="24" alt="" /> **Cacho · peso 5** | Acrescenta classificação e associação explícita. Refina polígonos de linhas e palavras, acentos e pontuação. | Herda a correção pontual. Edita e dá o veredito sobre a linha inteira, com justificativa ao alterar o texto. | Acrescenta datas secundárias, papéis, parentescos explícitos, assinaturas, moradias e ocupações. |
| <img src="../../../app/frontend/public/levels/vinho.png" width="24" alt="" /> **Vinho · peso 10** | Revisa o conjunto, resolve composição e continuidade e realiza a perícia documental. | Compara propostas, arbitra divergências, ajusta pontuação e fixa o gabarito da linha. | Acrescenta inferências fundamentadas e reconstruções históricas com indicação de incerteza. |

### Orientação específica dentro de Segmentar

- **Videira.** Mostrar o manuscrito com o parágrafo principal, a assinatura e um eventual selo destacados no exemplo. Pedir primeiro o contorno da área geral. Depois, mostrar como separar duas linhas que se encostam e como acrescentar uma palavra curta que ficou sem marcação. A tarefa termina quando a pessoa percorre áreas, linhas e palavras e indica o que ainda lhe gera dúvida. A conformação precisa de cada haste fica para o refinamento.
- **Cacho.** Pedir que a pessoa distinga tipo de unidade (batismo, casamento, óbito, termo de abertura ou encerramento) de função da área (texto principal, título, assinatura, data, nota ou selo). Mostrar como relacionar uma sub-área à área física e como associá-la ao assento. Ampliar exemplos de hastes de “t” e “b”, descendentes de “p” e “q” e maiúsculas que invadem a faixa vizinha. Preservar o acento com a letra a que pertence e distinguir a pontuação na camada de palavras e sinais conforme a imagem.
- **Vinho.** Abrir o trabalho já feito, com acesso direto às divergências. Revisar contornos, início e fim do documento e partes que continuam na mesma página ou em outra. Identificar frente, verso, capa, contracapa e tipo de folha com evidência visual. Usar a Perícia para marcas no papel, danos, rasgos e impacto na leitura, mantendo essas observações junto à face examinada.

### Mensagens e ações ao entrar em cada aba

| Nível | Segmentar | Lapidar | Contextualizar |
| --- | --- | --- | --- |
| **Videira** | “Contorne este batismo. Depois confira se alguma linha ou palavra ficou de fora.” **Conferir área** | “Que palavra você consegue ler? Clique nela e escreva como aparece no papel.” **Confirmar palavra** | “Selecione o nome no texto. Depois marque as datas e onde ocorreu o evento.” **Marcar trecho** |
| **Cacho** | “Que parte do documento é esta? Confira o contorno e indique a qual registro pertence.” **Classificar trecho** | “Leia a linha até o fim e confira a sua escrita com a imagem.” **Confirmar linha** | “A quem se refere esta informação? Selecione a passagem que estabelece o vínculo.” **Vincular informação** |
| **Vinho** | “Confira o limite do assento e examine a outra face quando houver continuação.” **Revisar composição** | “Compare as leituras com o manuscrito e confira também a pontuação.” **Comparar leituras** e **Fixar gabarito** | “Que evidência sustenta esta interpretação? Registre também as alternativas.” **Registrar hipótese** |

## Validação por peso e uso no treinamento

**Regra central.** O limiar é **peso acumulado maior ou igual a 10** para o mesmo alvo, a mesma versão e a mesma decisão, com um voto ativo por conta distinta. Um Vinho pode atingir o limiar sozinho. Abaixo de 10, a revisão fica disponível para outras pessoas habilitadas. A confiança estimada pela IA, o progresso pessoal, a taxa de acerto e os créditos na vila são medidas independentes dessa soma.

| Situação | Resultado esperado |
| --- | --- |
| Cinco Videiras confirmam “Pedro” na mesma ocorrência e versão. | 5 × 2 = 10. A palavra é validada. As palavras vizinhas e a linha integral continuam com suas próprias revisões. |
| Um Cacho e duas Videiras confirmam aquela palavra. Outra Videira concorda depois. | 5 + 2 + 2 = 9, ainda pendente. Com mais 2, chega a 11 e passa. |
| Dois Cachos confirmam a mesma linha completa. | 5 + 5 = 10. A linha fica validada por consenso. O registro pode avançar quando todas as demais linhas também estiverem validadas. |
| Um Vinho, após comparar as propostas, fixa “no mez de Maio.” | 10. Essa versão integral passa e fica identificada como gabarito editorial. O caminho por consenso também é suficiente para o treino. |
| Uma pessoa confirma duas vezes, confirma cinco palavras diferentes ou marca “Tenho dúvida”. | Repetir uma confirmação conserva um único voto. Palavras diferentes têm alvos distintos. Se a pessoa troca sua confirmação por dúvida, seu voto deixa a soma daquela versão. A revisão segue para outras pessoas. |
| Duas pessoas defendem grafias diferentes para o mesmo trecho. | Cada alternativa mantém evidência e votos próprios. A tela do Vinho mostra a divergência. A exportação usa somente a versão vigente e validada. |

**Edição e reabertura.** Registrar a predição original e, a cada decisão, etapa, alvo, conteúdo ou geometria, versão de base, autor autenticado, nível e peso no momento do ato, data, ação e justificativa quando aplicável. Uma correção confirmada inicia a nova leitura com o peso do próprio autor. Sugerir uma leitura possível, salvar um rascunho, pular ou abrir um item nunca equivale a confirmá-lo. Uma promoção de nível vale para as decisões futuras.

Alterar uma palavra que integra a leitura corrente gera nova versão da linha e reabre a validação integral. Uma proposta alternativa a um gabarito fica disponível para revisão, com substituição explícita e histórico. Mudanças geométricas reabrem a conferência dos contornos atingidos. Mudanças de texto ou pertencimento reabrem os vínculos contextuais dependentes para reconferência. O histórico conserva o que foi aceito e utilizado em cada versão. Em edição concorrente, o servidor confere a versão de base antes de gravar, informa o conflito e devolve o estado atual, preservando a proposta local para comparação.

| Etapa | Exemplo de treinamento a preparar | Condição para usar |
| --- | --- | --- |
| Segmentar | Imagem e contornos de áreas, linhas, palavras ou sinais, com seus rótulos quando a tarefa for classificação. | A geometria ou o rótulo usado como alvo atingiu 10 na versão vigente. Manter separados os julgamentos de geometria, classificação e associação. |
| Lapidar | Recorte da linha e transcrição humana literal para o HTR. Uma correção pontual também pode compor um conjunto próprio de palavras quando houver recorte correspondente. | Na linha, tanto a geometria usada no recorte quanto o texto integral atingiram 10 em suas revisões. Exigir texto utilizável e imagem recuperável. A validação de leitura dispensa contexto genealógico e visita à vila. |
| Contextualizar | Texto validado com menções e campos, e relações explicitamente documentadas para extração de informação. | A anotação usada como alvo atingiu 10 e remete à versão validada e à sua fonte. Identificar exemplos vindos de metadados. Manter hipóteses históricas fora do conjunto de fatos afirmados pelo texto. |

**Efeito de chegar a 10.** O exemplo satisfaz a validação humana daquela tarefa. A prévia e o exportador devem aplicar a mesma regra, indicar pendências de material e registrar quais versões entraram no conjunto do livro. A execução do fine-tuning continua sendo uma operação própria. Uma nova predição ou um novo modelo não substitui silenciosamente o trabalho humano. A passagem da geometria do quórum atual de três pessoas para o peso 10 exige atualização conjunta da prévia, da exportação e das filas.

## Abas e design system

As três etapas ocupam **abas próprias de primeiro nível** na área de trabalho. Cada aba usa o espaço central para a imagem, a leitura ou a ficha que a tarefa exige. Um painel lateral pode apoiar navegação ou detalhes. O fluxo principal inteiro precisa funcionar na área da etapa. O cabeçalho identifica etapa, livro, registro ou página, nível com ícone e progresso na unidade correta.

| Aba | Área principal | Informação de apoio |
| --- | --- | --- |
| **Segmentar** | Imagem com zoom, controles de desenho e troca entre Áreas, Linhas e Palavras. | Lista de itens da página, progresso por camada, ajuda visual do nível e, para Vinho, continuidade e Perícia. |
| **Lapidar** | Índice completo do registro, linha em foco, recorte e seleção de palavras. Para Vinho, comparação de versões no mesmo espaço de leitura. | Página e componente de origem, dúvidas, sugestões e acesso ao manuscrito completo. |
| **Contextualizar** | Texto validado selecionável e ficha de pessoas e eventos sincronizada com a seleção. | Origem do campo, relações e, para Vinho, evidências e alternativas de cada hipótese. Enquanto houver linha pendente, mostrar o motivo e o acesso direto à linha em Lapidar. |

**Design system Luso Ancestry.** Usar os tokens e componentes já sincronizados do guia 2.0, a tipografia do aplicativo (Fraunces, Instrument Sans e JetBrains Mono), os controles de formulário, os diálogos e a paleta documental existentes. Reutilizar os três PNGs oficiais com o componente ou a classe de nível do aplicativo. Mostrar nome legível ao lado do ícone no cabeçalho e na legenda de autoria. Reservar o detalhe numérico de votos para a visão administrativa, conforme o comportamento atual. O colaborador recebe retorno sobre o efeito da contribuição, por exemplo “Palavra confirmada” ou “Linha aguardando outra leitura”. [Guia visual e paleta](../../../design-system/README.md)

**Interação verificável.** A área selecionada continua visível no manuscrito nos temas claro e escuro. Estados de seleção, dúvida, pendência e validação usam texto ou símbolo além da cor. Por teclado deve ser possível escolher aba, linha, palavra e ação, ampliar a imagem e voltar ao item após fechar o diálogo. Em tela estreita, alternar imagem e ficha preserva o trecho em foco. Exibir salvamento, falha com nova tentativa, conflito de versão, fila vazia e etapa bloqueada. Ao retomar, restaurar livro, registro, aba, item e rascunho quando disponível. Abrir uma aba ou navegar entre itens não gera voto.

**Autorização.** A interface deriva a experiência da sessão autenticada. O servidor verifica operação, nível, alvo, campos autorizados e versão antes de aceitar cada mudança, inclusive por rotas de edição geral ou de missões. Para a Videira, aceita a correção de “Pedro” no intervalo selecionado. Substituir uma linha inteira, gravar parentescos e fixar gabarito exigem as permissões correspondentes. Uma contribuição pontual preserva o trabalho de outros usuários em palavras e campos diferentes.

## Vila dos Antepassados · recompensa e autoria

Depois que a contextualização produz uma pessoa e um evento documentados, **Ver na vila** abre a localidade correspondente. Num batismo, a igreja pode receber o personagem e uma placa com nome histórico, evento, data, fonte e créditos. A placa deve permitir reconhecer tanto quem encontrou uma palavra difícil quanto quem reviu a linha e fixou o gabarito.

O Vinho recebe maior reconhecimento pela responsabilidade assumida e pelo trabalho complexo aceito. Ao contribuir para muitos batismos de uma freguesia, pode colocar mais pessoas documentadas na vila e ter seu nome de exibição destacado nos eventos pelos quais respondeu. Mostrar o motivo do destaque, a localidade e o conjunto de batismos considerado. A Videira também precisa conseguir ver onde sua contribuição foi usada.

Vincular cada crédito à contribuição, ao registro e à pessoa histórica. Reabrir a tela, repetir a confirmação ou treinar outro modelo não concede outra pessoa ou outra recompensa pelo mesmo ato. Uma casa baseada em inferência leva essa indicação na vila e permite consultar a evidência. A quantidade de pessoas liberadas por marco e a fórmula de destaque ficam como decisões de produto em aberto. Os pesos **2, 5 e 10** já estão definidos para validação.

## Pontos de implementação no aplicativo atual

O quadro parte dos arquivos do repositório em 3 de dezembro de 2026. Ele indica os pontos de integração para o desenvolvimento e não atesta implantação no ambiente de produção.

| Base existente | Mudança necessária |
| --- | --- |
| O editor tem revisão geométrica por camada, composição e Perícia. [Segmentação](../../../app/frontend/src/components/annotations/SegmentationPanel.tsx) · [Composição](../../../app/frontend/src/components/annotations/RegionWorkflowPanel.tsx) · [Perícia](../../../app/frontend/src/pages/PericiaPage.tsx) | Reunir as ferramentas na aba Segmentar, com tarefas por nível e operações distintas de desenho, classificação e associação. |
| A correção de linhas oferece recorte, contexto, justificativa e decisões por versão. O código permite editar texto como Videira, embora entregáveis anteriores descrevam essa permissão de outra forma. [Editor de linhas](../../../app/frontend/src/components/annotations/ConfirmLines.tsx) · [Regra de revisão](../../../app/backend/app/core/line_review.py) | Reaproveitar a edição integral para Cacho e Vinho. Criar o painel do registro, a correção pontual com peso próprio e o comparador editorial. A estatística de acerto existente pode continuar usando o gabarito como referência. |
| A revisão textual já define pesos 2/5/10. O filtro de treino geométrico ainda conta três pessoas distintas. [Geometria](../../../app/backend/app/core/segmentation_review.py) · [Prévia de treino](../../../app/backend/app/api/training.py) · [Exportador HTR](../../../src/recognition/htr/training/export_supabase.py) | Aplicar o limiar ponderado ao alvo certo em toda a cadeia. Preservar votos e versões legados com sua procedência. Manter a convenção de peso legado da revisão textual. Para geometria, definir como tratar decisões sem nível histórico e pedir reconferência quando faltar evidência. |
| A ficha deriva campos a partir de menções. A missão de batismo já capta informações básicas e liga a pessoa à vila. A gravação geral de menções trabalha com o conjunto do registro. [Registros e menções](../../../app/backend/app/api/records.py) · [Missões](../../../app/backend/app/api/missions.py) · [Permissões](../../../app/backend/app/core/auth.py) | Oferecer marcação por trecho e campo com revisão própria. Permitir campos básicos a Videira e fatos explícitos a Cacho. Separar hipóteses e proteger campos fora do alcance da operação. Vincular cada menção à linha validada. |
| Miniaturas, visitas recentes e missões têm vocabulários e progressos próprios. A missão de seis passos mostra Vila na faixa de passos. [Miniaturas](../../../app/frontend/src/components/pages/PageThumbnails.tsx) · [Visitas](../../../app/frontend/src/types/contributions.ts) · [Missão](../../../app/frontend/src/pages/MissionPage.tsx) | Mapear tarefas antigas às três abas, preservar acesso por links e retomada de rascunhos. Manter os passos úteis como instruções internas. Apresentar a vila como recompensa e levar a ela os créditos individuais e coletivos. |

**Sequência de desenvolvimento proposta.** Primeiro, alinhar permissões, alvos, versões e cálculo do peso com a prévia e o exportador. Em seguida, organizar as três abas e adaptar Segmentar por nível. Implementar a correção pontual e a revisão de linha por registro antes de liberar a contextualização. Por fim, ligar fatos, hipóteses e créditos à vila. Cada entrega pode ser aceita com os cenários abaixo.

## Roteiro de aceite

Usar um livro de teste com dois batismos adjacentes, um deles continuado no verso, uma assinatura na margem, uma palavra ambígua e uma data de nascimento diferente da data do batismo. Os dados de Tinhela, “Pedro” e “Rua das Videiras” usados neste documento são exemplos didáticos.

| Verificação | Ação e resultado observável |
| --- | --- |
| Navegação e perfil | Entrar com cada um dos três níveis. As três abas têm os mesmos nomes e exibem ferramentas, orientações e ícone da conta correta. A recompensa aparece fora da sequência de etapas. Tentar uma operação de nível superior pela API é recusado. |
| Composição entre páginas | Associar explicitamente o texto e a assinatura do verso ao primeiro batismo. Lapidar reúne suas linhas em ordem, indica a página de origem e exclui o batismo vizinho. Uma nota de vínculo desconhecido pode permanecer solta. Um batismo sem `main_text` pode ser salvo em rascunho e precisa desse componente para ser verificado. |
| Geometria e perícia | A Videira encontra um “e” sem marcação. O Cacho ajusta a faixa para conservar a cauda do “p”. O Vinho registra o rasgo no verso. A marca física permanece na Perícia. Os três atos aparecem com alvos e autoria próprios. |
| Palavra e dúvida | Selecionar a segunda ocorrência de “pedra”, gravar “Pedro” e recarregar. Somente essa ocorrência mudou. Repetir a confirmação mantém peso 2. Pular a próxima ou indicar dúvida não lhe acrescenta peso e permite encerrar a sessão. |
| Consenso e gabarito | Exercitar 9, 10 e 11 pontos no mesmo alvo. Duas versões divergentes ficam separadas. O Vinho compara as propostas, conserva “anno”, “mez”, “Jayme” e o ponto final, fixa o gabarito e recupera a decisão no histórico. |
| Avanço do registro | Validar todas as linhas da primeira página e deixar uma linha associada no verso pendente. Contextualizar identifica essa linha. Validá-la libera a ficha. Uma correção posterior na leitura vigente reabre a linha e sinaliza as menções dependentes. |
| Fatos e hipóteses | Marcar o nascimento e o batismo em campos distintos, indicar a origem da paróquia e vincular a assinatura ao signatário. O sobrenome coincidente sustenta uma hipótese de parentesco. A exportação de fatos e a ficha pública preservam o estatuto de cada afirmação. |
| Treino e imagem | Comparar prévia e exportação para um livro com recorte válido, outro exemplo com peso insuficiente e um com imagem indisponível. Somente exemplos com material utilizável e decisões suficientes entram no conjunto correspondente. Recuperar a mesma imagem remota recompõe as marcações. |
| Concorrência e retomada | Duas contas editam a mesma versão. A gravação concorrente pede reconferência. Reenviar uma operação após falha de rede preserva voto e crédito únicos. Ao retomar o registro, o usuário reencontra o item e o que ainda falta. |
| Reconhecimento e design | Depois das três etapas, abrir a vila e verificar pessoa, evento, local e autoria de cada papel. Conferir, em tema claro, escuro e em tela estreita, a leitura da placa, o foco de teclado, os três ícones e a volta do crédito ao registro de origem. |
