# Diretriz de importação, identificação e processamento de imagens

> Especificação de arquitetura; não é declaração de funcionalidades concluídas.
> Estado verificado e pendências: [IMP-01](../deliverables/IMP-01-importacao-imagem-url.md),
> [IMP-02 — cache do navegador](../deliverables/IMP-02-cache-navegador.md),
> [IMP-03 — metadados](../deliverables/IMP-03-metadados.md) e
> [IMP-04 — visualização](../deliverables/IMP-04-visualizacao-documentos.md) e
> [IMP-01A — fontes multi-provedor](../deliverables/IMP-01A-validacao-multi-provedor.md).
> Revisada em 19/11/2026: integração por metadados DIGITARQ e Archeevo/AUC, cache do navegador,
> metadados obrigatórios e visualização de imagem remota/cacheada.
> Os cenários de processamento, revisões e treinamento continuam como requisitos futuros.

## 1. CONTEXTO E VISÃO DO PROJETO

Precisamos iniciar uma nova etapa de desenvolvimento do aplicativo, modificando a maneira como imagens de registros paroquiais são importadas, identificadas, visualizadas e processadas.

Atualmente, o aplicativo trabalha principalmente com imagens importadas localmente. A pesquisadora precisa baixar os documentos de plataformas externas, como o Tombo.pt ou os próprios arquivos históricos, e depois fazer o upload dos arquivos para utilizá-los no sistema.

Esse fluxo não é adequado para a visão de longo prazo do projeto.

O objetivo é transformar o aplicativo em uma plataforma colaborativa de inteligência artificial especializada em registros paroquiais históricos. A plataforma deve oferecer ferramentas de segmentação, reconhecimento de escrita manuscrita (HTR), transcrição, interpretação genealógica e validação colaborativa.

**Não queremos construir um novo arquivo histórico nem assumir a responsabilidade de armazenar os documentos digitalizados.**

Os arquivos originais devem continuar hospedados nas instituições e plataformas responsáveis por sua preservação. Nossa aplicação será responsável pelo processamento inteligente desses documentos e pelo armazenamento dos dados produzidos a partir deles.

Portanto, o princípio fundamental dessa arquitetura é:

**Armazenar permanentemente a identidade do documento, seus metadados, suas anotações, suas transcrições e seu histórico de processamento, mas não necessariamente os bytes da imagem original.**

As imagens devem ser obtidas diretamente de suas fontes externas sempre que necessário, processadas temporariamente e descartadas após a utilização, respeitando as condições de acesso e reutilização de cada provedor.

Essa mudança precisa preservar integralmente as funcionalidades atuais de segmentação, edição de polígonos, linhas, palavras, transcrição, verificação e treinamento.

---

# 2. PRINCÍPIO FUNDAMENTAL: SEPARAR A IMAGEM DO CONHECIMENTO PRODUZIDO

A arquitetura deverá tratar a imagem original e as informações extraídas dela como elementos independentes.

### 2.1. O que deve ser preservado permanentemente

O banco de dados deverá armazenar:

- Identidade da fonte documental;
- Identidade do livro;
- Identidade individual de cada página;
- URL original e referências de acesso à imagem;
- Identificadores externos do documento;
- Metadados históricos e geográficos;
- Dimensões e características técnicas da imagem;
- Hash ou fingerprint para identificação do conteúdo;
- Polígonos e coordenadas de todas as áreas anotadas;
- Linhas e palavras detectadas;
- Transcrições produzidas pela IA;
- Correções realizadas pelos pesquisadores;
- Transcrições verificadas;
- Informações genealógicas extraídas;
- Histórico de processamento;
- Versões dos modelos utilizados;
- Histórico de contribuições e validações dos usuários;
- Informações que permitem reconstruir os conjuntos de treinamento.

### 2.2. O que não deve ser armazenado permanentemente

Por padrão, não devemos manter:

- Cópias integrais das imagens originais;
- Cópias duplicadas de livros;
- Recortes de imagens utilizados apenas durante o processamento;
- Arquivos temporários do Kraken;
- Imagens intermediárias geradas durante a segmentação;
- Cópias permanentes de imagens utilizadas apenas para visualização.

Os arquivos podem existir temporariamente durante a importação, visualização, segmentação, transcrição ou treinamento, mas precisam ter um ciclo de vida definido e mecanismos automáticos de limpeza.

Exceções só deverão existir mediante uma decisão explícita de produto e autorização adequada para armazenamento.

---

# 3. NOVA ESTRUTURA DE ORGANIZAÇÃO: SOURCE, BOOK E PAGE

A arquitetura deve organizar os documentos em três entidades principais, independentes dos caminhos físicos dos arquivos.

É necessário analisar o banco de dados atual e adaptar essa estrutura aos modelos já existentes, evitando duplicações desnecessárias.

## 3.1. SOURCE — origem documental

Representa a instituição, o arquivo ou a plataforma responsável pela disponibilização do documento.

Exemplos:

- Tombo.pt;
- Arquivos distritais;
- Arquivos municipais;
- DigitArq;
- Outros repositórios digitais;
- Upload local realizado por um pesquisador.

Informações relevantes:

- Identificador interno;
- Nome da instituição ou plataforma;
- Tipo de provedor;
- URL principal;
- País;
- Instituição responsável;
- Plataforma técnica utilizada;
- Tipo de integração disponível;
- Condições de acesso;
- Informações de licença e permissões de reutilização;
- Status de disponibilidade.

O sistema deve permitir adicionar novos provedores futuramente, sem necessidade de reconstruir o funcionamento geral do aplicativo.

## 3.2. BOOK — livro ou unidade documental

Representa um livro histórico, independentemente da quantidade de páginas.

Exemplo:

**Livro de Batismos — Vila Nova de Famalicão — 1910.**

Cada livro deverá possuir:

| Campo | Descrição |
|---|---|
| id | Identificador interno único |
| source_id | Origem documental |
| external_id | Identificador do livro na fonte |
| title | Nome do livro |
| document_type | Categoria documental |
| country | País |
| district | Distrito |
| municipality | Município |
| parish | Paróquia |
| year_start | Ano inicial |
| year_end | Ano final |
| source_url | URL original do livro |
| total_pages | Quantidade total de páginas |
| metadata_status | Estado de identificação dos metadados |

Outros metadados poderão ser acrescentados conforme os provedores disponibilizarem informações.

O identificador interno do livro deverá permanecer estável mesmo que o endereço externo seja alterado.

## 3.3. PAGE — página individual

Essa será uma das entidades mais importantes da nova arquitetura.

Cada página deverá possuir identidade própria e estar associada ao livro correspondente.

Informações importantes:

| Campo | Descrição |
|---|---|
| id | Identificador interno estável |
| book_id | Livro ao qual pertence |
| source_id | Origem documental |
| external_page_id | Identificador da página na fonte |
| page_number | Número ou posição da página |
| page_label | Identificação apresentada pelo arquivo |
| source_image_url | Referência original da imagem |
| width | Largura original da imagem |
| height | Altura original da imagem |
| mime_type | Formato da imagem |
| checksum | Hash do conteúdo obtido |
| etag | Identificador de versão HTTP, quando disponível |
| last_modified | Data de modificação informada pela origem |
| availability_status | Disponibilidade atual da imagem |
| document_type | Categoria documental |
| page_role | Função da página no documento |
| category_status | Estado da classificação |

A URL não deverá ser utilizada isoladamente como identificador permanente da página.

Precisamos considerar que ela pode mudar, expirar ou apontar para uma versão diferente do documento.

A identidade deverá priorizar identificadores estáveis oferecidos pelo provedor, como IDs de documento e imagem, complementados por checksum e metadados técnicos.

---

# 4. SISTEMA DE CATEGORIZAÇÃO OBRIGATÓRIA

Toda imagem registrada na plataforma precisa possuir uma classificação documental.

Não podemos ter imagens sem categoria definida ou registros cuja natureza documental seja desconhecida sem que isso esteja explicitamente representado.

É importante separar três conceitos:

### 4.1. Categoria documental

Identifica o tipo de registro histórico:

- Batismos;
- Casamentos;
- Óbitos;
- Sepultamentos;
- Crismas;
- Registros mistos;
- Índices;
- Outros documentos;
- Aguardando classificação.

### 4.2. Função da página

Identifica o papel daquela página dentro do livro:

- Página de registros;
- Página de índice;
- Capa;
- Página em branco;
- Página com anotações marginais;
- Folha adicional;
- Outros.

### 4.3. Tipo de área

Continua pertencendo ao sistema de anotações já existente:

- Registro inteiro;
- Texto principal;
- Detalhes;
- Outras categorias semânticas já implementadas.

Esses três níveis não devem ser confundidos.

A classificação documental poderá ser herdada do livro e sobrescrita individualmente quando uma página apresentar conteúdo diferente.

Uma categoria como `pending_classification` pode existir para representar registros que ainda precisam de classificação, mas não deverá ser considerada uma classificação concluída.

A interface deverá informar claramente quais páginas ainda precisam ser classificadas.

A classificação deverá possuir também uma origem:

- Herdada do livro;
- Definida manualmente;
- Sugerida pela IA;
- Confirmada por um pesquisador.

Sugestões automáticas não devem ser tratadas como classificações humanas confirmadas.

Páginas sem classificação confirmada não deverão ser consideradas completamente catalogadas nem elegíveis para determinadas etapas de validação ou treinamento que dependam dessa informação.

---

# 5. SISTEMA DE IMPORTAÇÃO POR URL

Essa será uma das principais funcionalidades da nova etapa.

O usuário deverá conseguir informar um endereço eletrônico e permitir que o aplicativo descubra a estrutura do documento.

Precisamos aceitar diferentes tipos de endereço:

1. URL de um livro hospedado em uma plataforma externa;
2. URL direta de uma imagem;
3. URL de um visualizador de documentos;
4. URLs de outras fontes compatíveis.

Não devemos assumir que o Tombo.pt possui uma API pública específica para todas essas operações.

Primeiro, investigue quais mecanismos de integração realmente estão disponíveis. Quando existir uma API oficial documental, dê preferência a essas interfaces.

Quando não existir integração padronizada, avalie adaptadores específicos para os provedores, respeitando suas condições de acesso.

## 5.1. Resolver de URLs

Criar uma camada responsável por receber uma URL e determinar sua natureza.

Ela deverá identificar:

- Se o endereço representa um livro;
- Se representa uma página;
- Se é uma imagem direta;
- Se pertence a um visualizador conhecido;
- Qual é o provedor;
- Qual é o identificador externo do documento;
- Se existe acesso automatizado permitido;
- Se é possível consultar os metadados e as dimensões das imagens.

O sistema deverá apresentar uma pré-visualização dos dados encontrados antes de concluir a importação.

Se não conseguir resolver uma URL, deve informar claramente o motivo e permitir uma alternativa, como fornecer um endereço direto da imagem ou utilizar o upload local.

Não deve tentar contornar autenticação, CAPTCHA ou restrições de acesso do provedor.

## 5.2. Integração documental por metadados

O adaptador DIGITARQ consulta metadados JSON e referências de imagens.
A descoberta não transfere imagens. No IMP-01, o navegador carrega a imagem
diretamente da instituição. Aquisição temporária para processamento é uma
etapa futura distinta da importação por referência.

## 5.3. Adaptadores de provedores

Desenvolver uma arquitetura extensível de provedores.

Cada adaptador deverá ser responsável por interpretar uma plataforma específica e devolver uma estrutura padronizada para o sistema.

Exemplos de adaptadores:

- Direct Image Provider;
- Tombo Provider;
- Archive HTML Provider;
- Local Upload Provider.

A implementação deverá permitir adicionar novos provedores no futuro sem modificar as funcionalidades de anotação, segmentação ou treinamento.

---

# 6. IMPORTAÇÃO DE LIVROS INTEIROS E DESCOBERTA DE PÁGINAS

Além da importação individual por URL, o usuário deverá poder importar um livro inteiro como unidade documental.

Exemplo de fluxo:

1. O usuário cola o link de um livro no Tombo.pt.
2. O sistema resolve a origem.
3. Identifica o livro.
4. Obtém sua estrutura documental.
5. Consulta a quantidade de páginas.
6. Cria ou recupera o registro do livro no banco de dados.
7. Registra as páginas descobertas.
8. Verifica quais páginas já existem na plataforma.
9. Apresenta o progresso de processamento do livro.

É fundamental distinguir a descoberta de uma página da obtenção dos bytes da imagem.

Registrar que existem 240 páginas não significa baixar ou armazenar as 240 imagens.

As páginas devem ser cadastradas com suas referências externas e seus metadados.

As imagens serão carregadas individualmente e sob demanda.

## 6.1. Reconhecimento de livros e páginas existentes

Antes de criar novos registros, o aplicativo deverá consultar seu próprio banco.

Caso o livro já exista:

- Não criar outro livro duplicado;
- Recuperar seus metadados;
- Recuperar sua quantidade de páginas;
- Identificar páginas já cadastradas;
- Identificar páginas ainda não trabalhadas;
- Recuperar os resultados anteriores.

Caso uma página já exista, consultar os dados associados a ela.

O sistema deve ser capaz de identificar que determinada imagem já foi processada anteriormente e devolver as informações existentes.

Essa busca deverá considerar os identificadores externos, os identificadores do provedor e o fingerprint do conteúdo.

Se houver correspondências ambíguas, apresentar os possíveis resultados para revisão humana, em vez de realizar uma associação incorreta.

---

# 7. IDENTIDADE DA IMAGEM E PRESERVAÇÃO DOS POLÍGONOS

Esta é uma das partes mais importantes de toda a implementação.

O projeto já possui um sistema de anotações com polígonos para áreas documentais, linhas e palavras.

Essas anotações precisam permanecer vinculadas à imagem correta, independentemente de ela estar armazenada localmente, disponível em uma URL externa ou sendo carregada temporariamente.

A imagem e seus polígonos não podem ser tratados como elementos independentes.

## 7.1. Identidade persistente

Cada página deverá ter uma identidade interna estável.

Além disso, precisamos identificar a versão exata da imagem utilizada para criar as anotações.

Para isso, utilizar, quando possível:

- ID do provedor;
- URL canônica;
- Dimensões originais;
- Orientação;
- SHA-256 do conteúdo;
- ETag;
- Data de modificação;
- Outros identificadores técnicos disponíveis.

O checksum SHA-256 deverá ser calculado quando os bytes da imagem estiverem disponíveis.

ETag e Last-Modified podem auxiliar na detecção de mudanças, mas não devem ser considerados substitutos universais de um checksum.

## 7.2. Sistema de coordenadas dos polígonos

Todos os polígonos devem estar associados ao sistema de coordenadas da imagem original, não às dimensões de exibição do navegador.

Investigue como o sistema atual armazena as coordenadas e preserve a compatibilidade.

A referência geométrica deverá considerar:

- Largura original;
- Altura original;
- Orientação;
- Identidade da página;
- Versão ou fingerprint da imagem;
- Sistema de coordenadas utilizado.

Preferencialmente, trabalhar com coordenadas normalizadas em relação à imagem integral ou com coordenadas em pixels originais acompanhadas das dimensões de referência, conforme for mais compatível com a arquitetura existente.

Não utilizar coordenadas relativas ao viewport, zoom ou tamanho visual do elemento HTML.

Ao redimensionar a visualização, os polígonos deverão acompanhar a imagem proporcionalmente, mantendo suas posições originais.

## 7.3. Recuperação de anotações existentes

Quando uma imagem for importada novamente:

1. Identificar a página;
2. Consultar sua identidade no banco;
3. Verificar o fingerprint da imagem;
4. Recuperar os polígonos existentes;
5. Recuperar as linhas e palavras;
6. Recuperar as transcrições;
7. Recuperar os resultados de verificação;
8. Recuperar o histórico de processamento.

Se a identidade e a versão da imagem forem compatíveis, os polígonos deverão aparecer exatamente nas posições anteriormente definidas.

Não executar automaticamente uma nova segmentação apenas porque a imagem foi carregada novamente.

A aplicação deve reconhecer o trabalho já realizado.

## 7.4. Imagens alteradas ou incompatíveis

Não podemos presumir que uma URL sempre retorna exatamente os mesmos bytes.

O arquivo original pode ser substituído, recortado, rotacionado ou disponibilizado em resolução diferente.

Quando a fonte retornar uma imagem com fingerprint diferente:

- Comparar as dimensões;
- Comparar proporções;
- Verificar orientação;
- Verificar identificadores externos;
- Determinar se existe compatibilidade geométrica;
- Registrar uma nova revisão da imagem, quando necessário.

Se houver alteração que possa comprometer o posicionamento dos polígonos, não reaplicar as anotações silenciosamente.

Marcar a imagem como necessitando de revisão geométrica.

Uma alteração apenas de resolução poderá permitir uma transformação proporcional segura, desde que o enquadramento e a orientação sejam compatíveis. Alterações de corte ou orientação não devem ser tratadas da mesma maneira.

Quando não houver certeza, preservar os polígonos originais e impedir sua associação automática à nova versão.

## 7.5. Imagens indisponíveis

Se uma instituição remover ou alterar o endereço da imagem, o registro da página e suas anotações devem permanecer no banco.

O sistema deve marcar a fonte como indisponível e preservar:

- Polígonos;
- Transcrições;
- Dados extraídos;
- Verificações;
- Histórico;
- Identificadores externos.

Entretanto, deve ficar claro que, sem recuperar a imagem original ou uma versão geometricamente compatível, não será possível exibir os polígonos sobre ela nem executar novamente o processamento visual.

A ausência da imagem nunca deve causar a exclusão das anotações.

---

# 8. CACHE E ARMAZENAMENTO TEMPORÁRIO

O aplicativo deverá trabalhar com arquivos temporários, não com um repositório permanente de imagens.

Criar uma estratégia de ciclo de vida para os arquivos.

## 8.1. Carregamento remoto

Quando uma página for selecionada:

1. O backend recupera a imagem da fonte autorizada;
2. Verifica o tipo e a integridade do conteúdo;
3. Obtém suas dimensões;
4. Calcula seu fingerprint, quando possível;
5. Disponibiliza a imagem para o visualizador;
6. Permite a utilização pelas ferramentas de anotação;
7. Disponibiliza os bytes ao pipeline do Kraken quando necessário.

## 8.2. Cache temporário

O cache deverá possuir:

- Tempo de expiração configurável;
- Limite de armazenamento;
- Política de limpeza automática;
- Identificação da imagem;
- Controle de tarefas que ainda estão utilizando o arquivo;
- Mecanismo para evitar que uma imagem seja removida durante um processamento ativo.

Imagens em uso por uma tarefa de segmentação ou treinamento deverão permanecer disponíveis até a conclusão da operação ou o encerramento seguro da tarefa.

Ao final, os arquivos temporários deverão ser eliminados.

Não armazenar indefinidamente cópias de imagens sob o pretexto de cache.

## 8.3. Segurança no acesso às URLs

Como o sistema fará requisições para endereços fornecidos pelos usuários, implementar proteções contra SSRF e outros riscos de requisições externas.

Considerar:

- Somente esquemas permitidos;
- Validação de domínios;
- Bloqueio de endereços privados e locais;
- Validação de redirecionamentos;
- Limites de tamanho;
- Timeouts;
- Validação de MIME type e assinatura real do arquivo;
- Tratamento seguro de respostas inesperadas;
- Rate limiting;
- Controle de autenticação;
- Proteção de credenciais e tokens temporários.

Nunca permitir que uma URL fornecida pelo usuário transforme o backend em um mecanismo irrestrito de acesso à rede interna.

URLs assinadas ou tokens de acesso temporários não devem ser armazenados como referências permanentes sem necessidade. Preferir identificadores estáveis e mecanismos seguros de renovação de acesso.

---

# 9. IMPORTAÇÃO DE ARQUIVOS LOCAIS TEMPORÁRIOS

O upload local continuará disponível como alternativa.

Entretanto, ele deverá utilizar a mesma arquitetura de identificação e processamento das imagens remotas.

Fluxo esperado:

1. O usuário seleciona um arquivo;
2. O backend recebe o arquivo;
3. O sistema valida o formato;
4. Calcula o SHA-256;
5. Identifica dimensões e características técnicas;
6. Cria ou recupera a identidade da página;
7. Permite anotações e processamento;
8. Armazena permanentemente apenas os metadados e os resultados;
9. Remove o arquivo temporário conforme a política de expiração.

Não exigir que o usuário mantenha uma pasta local sincronizada com o aplicativo.

### Recuperação de arquivos locais

Como o arquivo será temporário, pode ocorrer de uma página ficar sem imagem disponível após o encerramento da sessão ou a expiração do cache.

Nesse caso:

- Manter as anotações e os metadados;
- Marcar a imagem como indisponível;
- Permitir que o usuário envie novamente o arquivo;
- Calcular novamente o checksum;
- Verificar se corresponde à imagem anteriormente utilizada.

Se o conteúdo for idêntico, recuperar a associação com a página existente e suas anotações.

Se for diferente, criar uma nova revisão e avaliar a compatibilidade geométrica.

É importante não prometer que uma imagem local apagada continuará visualizável. Os dados das anotações sobrevivem, mas o arquivo precisa estar novamente disponível para desenhar a sobreposição ou executar um novo processamento.

---

# 10. IDENTIFICAÇÃO DE IMAGENS JÁ PROCESSADAS E RECUPERAÇÃO DO CONHECIMENTO

O sistema deverá consultar seu próprio banco sempre que uma imagem for importada.

Esse comportamento é essencial para evitar trabalho duplicado.

Imagine que uma pesquisadora importe uma página de batismo de 1910 que outra pessoa já segmentou, transcreveu e validou.

O aplicativo deverá identificar a página e recuperar o trabalho existente.

As informações que poderão ser recuperadas incluem:

- Quantidade de registros;
- Polígonos de registros;
- Polígonos de texto principal;
- Polígonos de detalhes;
- Linhas;
- Palavras;
- Transcrições;
- Correções;
- Validações;
- Informações genealógicas;
- Histórico de modelos e processamento;
- Situação de elegibilidade para treinamento.

A aplicação não deverá criar uma segunda versão de todo esse trabalho.

### 10.1. Não confundir memória do modelo com conhecimento armazenado

É importante manter duas operações separadas:

**Recuperação de informações já cadastradas:**

Quando a página é reconhecida, o aplicativo consulta diretamente o banco e recupera as anotações e os resultados associados àquela página.

**Inferência por inteligência artificial:**

Quando uma página ainda não foi processada, o aplicativo utiliza o modelo HTR e as demais ferramentas de IA para produzir novos resultados.

Não devemos depender da suposição de que um modelo treinado conseguirá recordar exatamente uma imagem que viu anteriormente durante o treinamento.

O modelo aprende padrões de escrita, não funciona como um banco de dados de páginas e anotações individuais.

Por isso, toda informação produzida em um processamento deverá ter vínculo explícito com a página, o fingerprint correspondente, a execução do modelo e a versão dos resultados.

---

# 11. COMPATIBILIDADE COM O KRAKEN E O PIPELINE EXISTENTE

A nova arquitetura deverá alimentar o pipeline atual sem exigir que o Kraken passe a depender diretamente de URLs.

O backend deverá buscar os bytes da imagem, disponibilizar um arquivo temporário ou um fluxo compatível com a implementação existente e executar o processamento normalmente.

O Kraken continuará recebendo imagens em formato compatível com suas operações.

O objetivo é modificar a entrada dos dados, não reconstruir o mecanismo de processamento.

Preservar:

- Detecção de áreas físicas;
- Detecção de linhas;
- Detecção de palavras;
- Relação entre linhas e palavras;
- Edição de polígonos;
- Edição individual de palavras;
- Anotações semânticas;
- Transcrições;
- Verificação humana;
- Persistência;
- Deduplicação geométrica já implementada;
- Idempotência da segmentação;
- Estruturas de treinamento existentes.

Não misturar a categoria documental da página com `region_type` ou com as categorias semânticas já existentes.

Não reintroduzir polígonos automáticos de áreas que foram descartados pela correção anterior.

As regras de proteção das anotações humanas devem permanecer intactas.

---

# 12. DATASET E TREINAMENTO CONTÍNUO

A arquitetura deve ser preparada para permitir a construção de datasets de treinamento a partir das informações validadas pelos usuários.

Para o treinamento HTR, os exemplos devem preservar a correspondência entre:

- Imagem original;
- Área ou linha correspondente;
- Coordenadas do recorte;
- Texto transcrito;
- Texto corrigido;
- Status de verificação;
- Identidade da página;
- Fingerprint da imagem;
- Versão do modelo;
- Origem documental;
- Condições de utilização para treinamento.

O treinamento deverá utilizar prioritariamente linhas e transcrições verificadas.

Não considerar uma simples previsão da IA como verdade de referência.

### 12.1. Recuperação temporária de imagens para treinamento

Quando houver necessidade de montar um lote de treinamento:

1. Identificar os exemplos elegíveis;
2. Recuperar as imagens originais a partir das fontes;
3. Verificar se os fingerprints e as referências são compatíveis;
4. Recuperar os polígonos das linhas;
5. Extrair os recortes temporariamente;
6. Associar cada recorte à transcrição validada;
7. Montar o dataset em ambiente temporário;
8. Executar o treinamento;
9. Registrar a versão do dataset e do modelo;
10. Excluir os arquivos temporários conforme a política de retenção.

Se uma imagem não estiver mais disponível, manter o registro textual e as anotações, mas marcar o exemplo como indisponível para treinamento visual.

Não incluir automaticamente imagens cujo uso para treinamento não tenha sido autorizado pelas condições da fonte.

### 12.2. Rastreabilidade

Precisamos saber quais exemplos foram utilizados em cada versão de treinamento.

Registrar:

- Versão do modelo;
- Identificação do dataset;
- Páginas utilizadas;
- Linhas utilizadas;
- Origem dos documentos;
- Data da execução;
- Métricas de treinamento e validação.

Não é necessário manter permanentemente os arquivos originais para manter essa rastreabilidade.

Entretanto, é necessário conservar as referências e os metadados suficientes para reconstruir os exemplos quando as fontes continuarem acessíveis.

---

# 13. PAINEL DE PROGRESSO DOS LIVROS E GAMIFICAÇÃO

A arquitetura também deverá permitir uma futura experiência colaborativa.

O objetivo é que diferentes usuários possam descobrir livros, importar páginas, corrigir transcrições e validar informações.

Cada livro poderá apresentar seu progresso geral.

Exemplo:

**Livro de Batismos — Vila Nova de Famalicão — 1910**

- Total de páginas identificadas: 240;
- Páginas cadastradas: 240;
- Páginas processadas: 85;
- Páginas anotadas: 70;
- Páginas com transcrição corrigida: 52;
- Páginas validadas: 32;
- Páginas elegíveis para treinamento: 28.

Esses indicadores deverão ser calculados a partir dos estados reais das páginas e dos respectivos registros.

### 13.1. Estados independentes

Não concentrar todas as etapas em um único status.

Cada página deverá possuir estados independentes para:

**Disponibilidade da imagem**
- Pendente;
- Disponível;
- Indisponível;
- Alterada;
- Aguardando reenvio.

**Processamento**
- Não processada;
- Em processamento;
- Processada;
- Falha.

**Anotação**
- Não iniciada;
- Em andamento;
- Concluída.

**Revisão**
- Pendente;
- Em revisão;
- Corrigida;
- Validada.

**Treinamento**
- Não elegível;
- Elegível;
- Incluída em dataset;
- Utilizada em treinamento.

Esses estados devem ser independentes, pois uma página pode estar validada e ainda não ter sido incluída em um treinamento, por exemplo.

### 13.2. Histórico de contribuições

Preparar a arquitetura para registrar:

- Quem identificou o livro;
- Quem importou a página;
- Quem realizou as anotações;
- Quem corrigiu a transcrição;
- Quem realizou a validação;
- Quando cada ação ocorreu.

Essa estrutura servirá futuramente para implementar pontos, reputação, conquistas e recompensas.

Evitar premiar repetidamente a mesma contribuição. Os eventos de recompensa deverão ser rastreáveis e idempotentes.

A gamificação completa pode ser implementada em uma etapa posterior, mas o banco deverá estar preparado para essa evolução.

---

# 14. INTERFACE DO USUÁRIO

A interface deverá oferecer três modalidades de entrada.

## A. Importar por URL

Um campo para inserir o link de um livro, página ou imagem.

Após a inserção, o sistema deverá apresentar:

- Origem identificada;
- Nome do livro;
- Tipo de documento;
- Localidade;
- Período;
- Quantidade de páginas, quando disponível;
- Páginas já cadastradas;
- Páginas ainda não processadas;
- Status da disponibilidade.

O usuário deverá poder confirmar a importação e selecionar as páginas desejadas.

## B. Importar livro inteiro

Permitir descobrir e cadastrar a estrutura documental de um livro completo, sem baixar todas as imagens.

O sistema deverá apresentar a lista de páginas e seus respectivos estados de processamento.

A imagem individual só será carregada quando o usuário abrir uma página.

## C. Importar arquivo local

Manter o seletor de arquivos para documentos que não possuem uma fonte externa acessível.

Explicar que o arquivo será utilizado temporariamente e que as anotações e os metadados permanecerão salvos, mesmo após a remoção da imagem temporária.

## D. Visualizador

O visualizador atual deverá continuar funcionando com todas as ferramentas de edição.

A origem da imagem não deverá alterar a experiência da pesquisadora.

Seja uma imagem remota ou upload local, a interface deve oferecer:

- Zoom;
- Navegação;
- Visualização;
- Polígonos;
- Edição;
- Linhas;
- Palavras;
- Transcrições;
- Seleção de áreas;
- Ferramentas de anotação.

A aplicação deverá indicar claramente quando uma imagem estiver indisponível ou quando sua versão não for compatível com as anotações existentes.

---

# 15. REQUISITOS DE BANCO DE DADOS E MIGRAÇÃO

Antes de modificar o banco, analisar integralmente as estruturas existentes.

Não presumir que será necessário criar todas as tabelas do zero.

Identificar como os atuais registros, páginas, imagens, linhas, palavras, áreas e transcrições se relacionam.

A nova arquitetura deverá ser integrada à estrutura existente.

Requisitos:

- IDs estáveis;
- Relações consistentes entre Source, Book e Page;
- Integridade referencial;
- Restrições de unicidade;
- Indexação dos identificadores externos;
- Indexação de fingerprints;
- Controle de versões das imagens;
- Histórico de processamento;
- Histórico de anotações;
- Preservação de dados existentes.

As alterações devem priorizar migrações aditivas e compatíveis.

Não excluir nem substituir imagens, registros, anotações ou dados antigos durante essa implementação.

Os registros que atualmente utilizam arquivos locais deverão continuar funcionando.

Não executar migrações destrutivas ou alterações de geometria sem uma estratégia explícita de preservação e recuperação.

---

# 16. TESTES E CRITÉRIOS DE ACEITAÇÃO

A implementação só deverá ser considerada concluída depois de testar os seguintes cenários.

### Cenário 1 — Importação de uma URL direta

- Informar a URL de uma imagem;
- Identificar corretamente o conteúdo;
- Carregar a imagem no visualizador;
- Processar com o Kraken;
- Criar anotações;
- Salvar as informações;
- Descartar o arquivo temporário.

Resultado esperado: a imagem não precisa permanecer armazenada permanentemente.

### Cenário 2 — Importação de um livro DIGITARQ

- Informar a URL documental do DIGITARQ;
- Identificar o livro;
- Consultar a lista de imagens do livro;
- Consultar a quantidade de páginas;
- Cadastrar as referências;
- Abrir uma página individual.

Resultado esperado: todas as páginas podem ser catalogadas sem baixar suas imagens integralmente.

### Cenário 3 — Importar novamente uma página conhecida

- Importar uma página já cadastrada;
- Identificar sua identidade;
- Consultar o banco;
- Recuperar os polígonos;
- Recuperar as linhas e palavras;
- Recuperar as transcrições;
- Recuperar as validações.

Resultado esperado: nenhum trabalho anterior é perdido ou duplicado.

### Cenário 4 — Persistência dos polígonos sem imagem armazenada

- Importar uma imagem;
- Criar vários polígonos;
- Salvar as anotações;
- Remover o arquivo temporário;
- Carregar novamente a mesma imagem pela URL original.

Resultado esperado: todos os polígonos aparecem exatamente nas posições originais.

### Cenário 5 — URL com imagem modificada

- Importar uma página;
- Criar anotações;
- Alterar a imagem disponibilizada na origem;
- Importar novamente.

Resultado esperado: o sistema reconhece a alteração, registra a nova versão e não aplica silenciosamente polígonos incompatíveis.

### Cenário 6 — Upload local temporário

- Enviar uma imagem;
- Criar anotações;
- Permitir a remoção do arquivo temporário;
- Enviar novamente o mesmo arquivo.

Resultado esperado: o checksum identifica o conteúdo e permite recuperar a página e suas anotações.

### Cenário 7 — Página indisponível

- Importar uma imagem remota;
- Criar anotações;
- Simular a indisponibilidade da fonte.

Resultado esperado: as informações continuam no banco, a página fica marcada como indisponível e nenhuma anotação é excluída.

### Cenário 8 — Treinamento

- Selecionar linhas verificadas;
- Recuperar suas páginas de origem;
- Baixar temporariamente as imagens;
- Extrair os recortes;
- Montar os pares imagem/transcrição;
- Executar a preparação do treinamento;
- Limpar os arquivos temporários.

Resultado esperado: o pipeline consegue utilizar os exemplos sem depender de uma cópia permanente do acervo.

### Cenário 9 — Regressão das funcionalidades existentes

Verificar:

- Segmentação;
- Edição de áreas;
- Edição de linhas;
- Edição de palavras;
- Reatribuição de palavras;
- Transcrições;
- Verificação;
- Deduplicação geométrica;
- Idempotência;
- Persistência;
- Exportação;
- Treinamento.

Resultado esperado: nenhuma funcionalidade anteriormente operacional pode ser comprometida pela nova arquitetura.

---

# 17. ORDEM DE IMPLEMENTAÇÃO

Não realizar uma reescrita geral do sistema.

A implementação deverá ser incremental.

### ETAPA 1 — Auditoria da arquitetura atual

Antes de modificar código:

1. Identificar como as imagens são recebidas;
2. Identificar onde são armazenadas;
3. Identificar como o banco representa cada página;
4. Identificar como as imagens são carregadas no visualizador;
5. Identificar como os polígonos são armazenados;
6. Identificar como o Kraken recebe os arquivos;
7. Identificar como funciona a exportação;
8. Identificar como o treinamento recupera os exemplos;
9. Identificar as dependências entre essas funcionalidades.

Produzir um mapeamento do fluxo atual, indicando os componentes que precisam ser adaptados.

### ETAPA 2 — Modelo de identidade documental

Implementar ou adaptar as entidades Source, Book, Page e ImageRevision.

Garantir que os registros existentes continuem funcionando.

Implementar a identificação persistente de imagens e a estrutura de metadados obrigatórios.

### ETAPA 3 — Resolver de fontes e integração DIGITARQ

Implementar a resolução de URLs e o adaptador DIGITARQ.

Permitir descobrir livros, páginas e imagens.

Não implementar integração específica com plataformas sem antes verificar seus mecanismos reais de acesso.

### ETAPA 4 — Visualização remota e cache temporário

Adaptar o visualizador para carregar imagens externas.

Implementar aquisição segura dos bytes, suporte às dimensões originais, cache temporário e limpeza automática.

Garantir que o visualizador continue oferecendo todas as ferramentas existentes.

### ETAPA 5 — Integração com Kraken e treinamento

Adaptar o fluxo de processamento para recuperar imagens remotamente quando necessário.

Garantir que o Kraken continue operando com arquivos ou dados compatíveis com sua implementação atual.

Implementar a recuperação de exemplos de treinamento pelas referências documentais.

### ETAPA 6 — Compatibilidade com upload local

Adaptar o upload atual para utilizar o mesmo sistema de identidade e armazenamento temporário.

Preservar as funcionalidades anteriores.

### ETAPA 7 — Organização e experiência colaborativa

Implementar a visão geral dos livros e suas páginas, indicadores de progresso e a estrutura de histórico de contribuições.

Preparar a arquitetura para a futura gamificação.

---

# 18. REGRAS OBRIGATÓRIAS DURANTE O DESENVOLVIMENTO

1. Antes de alterar qualquer código, compreender a implementação existente.
2. Não presumir que a aplicação possui uma API ou integração com o Tombo.pt sem verificar.
3. Não armazenar permanentemente os bytes das imagens como comportamento padrão.
4. Não utilizar URLs como única fonte de identidade das páginas.
5. Não perder anotações quando uma imagem ficar indisponível.
6. Não reaplicar polígonos a versões incompatíveis de imagens.
7. Não alterar o sistema atual de coordenadas sem verificar a compatibilidade e preservar os dados.
8. Não modificar desnecessariamente as tabelas e relações existentes.
9. Não comprometer as funcionalidades de segmentação, transcrição, verificação e treinamento.
10. Não executar automaticamente uma nova segmentação quando uma página já possuir resultados válidos.
11. Não confundir a identificação de uma imagem com a capacidade de um modelo HTR de recordar individualmente aquela imagem.
12. Não presumir que uma imagem acessível publicamente está automaticamente autorizada para treinamento.
13. Não excluir dados existentes para simplificar uma migração.
14. Não implementar funcionalidades de gamificação em detrimento da integridade dos dados.
15. Registrar erros de integração e disponibilizar mensagens compreensíveis para o usuário.

Toda alteração deverá possuir testes apropriados.

---

## 18.1 SITUAÇÃO DOS ENTREGÁVEIS IMP

O estado atual do código e as evidências de validação são mantidos nos
documentos IMP-01 a IMP-04 referenciados no cabeçalho. O princípio comum é
persistir identidade, proveniência, metadados e anotações, permitindo que os
bytes permaneçam no provedor ou na cache temporária do navegador.

| Entregável | Cobertura atual | Limite conhecido |
|---|---|---|
| IMP-01 — Importação por URL | DIGITARQ e primeira integração Archeevo/AUC: resolução de descrições, hierarquia, listagem de imagens e URLs públicas de disseminação; botão lateral. | Confirmação Archeevo aguarda aplicação manual da migração 032; outros portais não são aceitos sem adaptador e validação próprios. |
| IMP-02 — Cache temporária | IndexedDB para imagens locais e remotas; segmentação local envia bytes sob demanda. | A disponibilidade da cache depende do navegador. Validação offline e gerenciamento global de espaço permanecem limitados. |
| IMP-03 — Metadados | Campos obrigatórios bloqueiam associação; edição e recuperação dos campos previstos. | A curadoria de Places continua explícita; texto livre não substitui a relação geográfica. |
| IMP-04 — Visualização | Zoom, navegação, rotação, ajustes visuais e imagem remota/cacheada; dimensão nativa supre dimensões ausentes no banco. | PDF não é suportado. A abertura com fonte indisponível e cache vazia continua sem imagem. |
| IMP-01A — Validação multi-provedor | Requisito recomendado; regra documentada para validar host, metadados, identidade, hierarquia e imagens antes de aceitar novas fontes. DigitArq e Archeevo/AUC são os únicos provedores atuais. | Expansão futura exige análise e adaptador específico; identidade de fundos/séries espelhados entre portais precisa de associação multi-fonte. |

Na revisão de 18/11/2026, IMP-04 passou a obter a geometria visual a partir das
dimensões nativas da imagem carregada quando o banco não tem dimensões
persistidas. Isso atende imagens DIGITARQ e cacheadas sem alterar o esquema.

### 18.1.1 Lacuna prioritária: versão da fonte remota

O cenário 5 da seção 16 já exige reconhecer quando os bytes da origem mudam.
Essa proteção ainda não está concluída: `images.sha256` pode ser fixado durante
processamento, mas não existe um fluxo completo de detecção, seleção e
preservação de versões remotas para páginas já anotadas. Sem esse fluxo, não se
deve substituir a imagem cacheada nem apresentar bytes diferentes como se
fossem a mesma base geométrica.

Antes de implementar a revisão de versão, definir como comparar a imagem
recebida, como sinalizar a divergência, como manter a versão anterior e como
permitir a revisão explícita sem apagar capturas ou anotações. Tratar como
conclusão do cenário 5; não criar um quinto entregável redundante.

---

# 19. RESULTADO FINAL ESPERADO

Queremos que o aplicativo funcione como uma plataforma inteligente que utiliza documentos históricos disponibilizados por outras instituições, sem precisar se tornar responsável por hospedar ou preservar esses documentos.

O fluxo ideal deverá ser:

1. Um pesquisador encontra um livro no Tombo.pt ou em outro arquivo.
2. Copia o link e cola no aplicativo.
3. O aplicativo identifica a origem, o livro e sua quantidade de páginas.
4. Consulta seu banco de dados para verificar se o livro já foi cadastrado.
5. Identifica quais páginas já foram trabalhadas.
6. Permite selecionar uma página disponível.
7. Carrega a imagem diretamente da fonte.
8. Recupera anotações e resultados anteriores, caso existam.
9. Permite trabalhar com segmentação, transcrição e validação.
10. Salva permanentemente as informações produzidas.
11. Descarta os arquivos temporários.
12. Atualiza o progresso do livro.

A aplicação deverá conseguir identificar que diferentes pesquisadores estão trabalhando sobre o mesmo livro e sobre as mesmas páginas.

O trabalho não deve ser duplicado simplesmente porque duas pessoas importaram a mesma URL.

O conhecimento produzido precisa ser compartilhado e recuperável.

**Princípio central do projeto: a imagem é a fonte documental; a identidade da página permite reencontrá-la; as anotações e os dados extraídos constituem o conhecimento permanente da plataforma.**

O objetivo é construir uma infraestrutura escalável de processamento colaborativo de registros paroquiais, capaz de integrar diferentes arquivos históricos e melhorar continuamente seus modelos de inteligência artificial por meio de dados revisados e validados por pesquisadores.
