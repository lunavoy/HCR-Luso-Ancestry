# Salvamento da segmentação — 26/11/2026

## Diagnóstico medido

A leitura de um livro real, com cerca de 7.900 itens, levou 8,3 s e fez 25
consultas ao Supabase. Concluir página chamava essa leitura duas vezes, antes
e depois do marco. O frontend também consultava a página ao entrar e ao sair
do estado de salvamento. Não eram duas gravações dos mesmos contornos, mas
leituras repetidas prolongavam a espera. Na amostra de 138 linhas do histórico,
houve duas decisões idênticas em intervalos inferiores a dois segundos;
isso demonstra repetição de decisões, sem provar a origem de cada clique.

Num livro temporário de teste, uma edição de contorno levou 7,29 s e fez 31
chamadas ao banco. A mesma operação, após a correção, levou 2,85 s e fez 13.
Concluir página caiu de 3,81 s / 15 chamadas para 1,25 s / 5 chamadas nesse
mesmo cenário. São medidas locais, com latência de rede, para uma página
pequena; não constituem um limite garantido para qualquer volume.

## Alterações

- Reutilizar a leitura da página, captura e anotações na conferência de versão
  e na aplicação do lote. Reler os contornos persistidos ao gerar a resposta
  mantém o ETag e as normalizações do banco como referência.
- Evitar atualizar estado da imagem/face quando um ajuste geométrico não
  mudou esse estado. Alterações de linhas verificadas mantêm a revisão
  necessária; geometria não confirma transcrição.
- Não repetir a realocação de linhas quando uma área é excluída. Uma
  correção de contorno de palavra também não precisa das duas gravações de
  sequência; elas continuam necessárias ao trocar a ordem das palavras.
- Consultar somente as colunas de geometria no fluxo de segmentação, sem
  buscar novamente áreas ou classificações documentais.
- Concluir página com resposta compacta da camada atual. Na primeira passagem
  não carregar linhas, palavras ou páginas vizinhas. Nas posteriores validar
  as camadas anteriores, sem carregar camadas posteriores.
- Retornar o estado já conferido ao concluir etapa, aplicando o marco gravado,
  em vez de reconstruir o livro uma segunda vez.
- Bloquear ações simultâneas no cliente antes da próxima renderização.
  No backend, a trava existente da página protege a conferência e o registro;
  decisões e marcos repetidos com a mesma geometria não geram novo evento.
- Fazer apenas uma atualização da camada atual após um lote geométrico,
  em paralelo com a decisão. Confirmar um contorno sem mudanças não a exige.

Uma gravação de geometria, a decisão pessoal sobre o contorno e o marco de
página são eventos diferentes. O histórico preserva essas finalidades; não
se deve remover um deles como se fosse uma cópia do outro.

## Verificação

`scripts/profile-segmentation.py` audita eventos recentes e mede leituras,
recusando requisições de escrita. Não exibe credenciais ou transcrições.
`scripts/check-segmentation-save-performance.py --verify` usa exclusivamente
um livro temporário e confere no banco que repetir Confirmar/Concluir página
não duplica eventos; ao terminar, remove somente os dados de teste.
Os testes de navegador simulam cliques repetidos, falha, recuperação,
exclusão de todos os contornos e permanência na imagem até Concluir página.

Não foi necessária uma alteração de esquema ou migração.

## Auditoria ampliada — 27/11/2026

O inventário estático em [persistence-inventory.json](../backend/persistence-inventory.json)
mapeia 49 rotas POST/PUT/PATCH/DELETE e 62 funções candidatas à revisão de
persistência. A busca sintática também sinaliza mutações em memória;
não é uma contagem de escritas reais. POST inclui ações de processamento e resolução, não apenas
gravações. O inventário não equivale a executar todas as rotas contra produção.
Também foram revisados os serviços do frontend, armazenamento local,
repositório de paleografia, importadores, proxies do site e conversores de
PAGE XML. Os proxies não gravam no banco; os conversores produzem dados para
os importadores. As medições abaixo usam exclusivamente documentos temporários.

### Problemas corrigidos

| Área | Custo encontrado | Comportamento após a correção |
| --- | --- | --- |
| Editor de imagem | Mudanças do estado de salvar e troca de página recarregavam a sequência semântica do livro | A sequência carrega ao entrar e quando muda a estrutura de áreas/registros; mover vértices não recarrega o livro. A edição explícita de continuidade continua conferindo uma sequência atual antes de vincular. |
| Catálogo de registros no editor | Consultas para um painel oculto durante Segmentar | Não é carregado nesse painel; fora dele, só recarrega quando a estrutura relevante muda. |
| Salvamento geral de anotações | Releitura de imagem, captura, anotações e transcrições já obtidas para conferir a versão | Uma leitura inicial compartilhada; a leitura final dos dados persistidos continua gerando resposta e ETag autoritativos. |
| Página reenviada sem mudanças | Atualizações desnecessárias de imagem e face, com novas leituras | Comparação dos campos efetivamente fornecidos encerra o salvamento sem escrita, depois de conferir o ETag. |
| Estado agregado da face | Novas consultas a captura, áreas, linhas e transcrições após cada alteração | O cálculo usa as leituras inicial/final já disponíveis; só atualiza a face quando o estado agregado muda. |
| Confirmação textual de muitas linhas | Consultas de votos e gravações de aprovação por linha | Consulta de evidências em lote; inserção de eventos em lotes de até 500; aprovação em lotes de até 200. Cada linha/versão/autor mantém sua evidência e o quórum existente. |
| Conteúdo dos registros | Regravação dos campos comuns/específicos sem alteração | Atualiza apenas os campos que mudaram; leituras independentes do conteúdo são paralelas. |
| Pessoas e menções dos registros | Apagar e recriar todos os vínculos e trechos citados | Preserva IDs e vínculos iguais. Insere os novos trechos antes de remover os retirados, evitando apagar evidências existentes quando a inserção falha. |
| Paleografia | Assinar URLs de recortes antes de uma edição e novamente na resposta; uma chamada de Storage por caractere na listagem | A conferência de autoria/revisão não assina URLs. A listagem assina os caminhos da página em uma única chamada; a resposta da edição assina uma vez. |
| Organização territorial | Recarregar todo o catálogo após salvar/excluir um nome ou relação | A tela aplica o item retornado pela API, ou remove apenas o item cuja exclusão foi confirmada. Falha mantém o item visível. |
| Categorias de área | Consultar cada candidato de código em sequência quando havia colisão | Uma consulta busca os candidatos; reutiliza a categoria existente ou insere uma nova. |
| Reconstrução do léxico | Limpar/reinserir toda a tabela, mudando IDs e gerando gravações mesmo sem alterações | Compara termos existentes, preserva IDs, insere novos e exclui somente obsoletos em lotes. A leitura das fontes continua global por ser uma reconstrução administrativa. |
| Marcos de classificação/composição | Reconstruir o contexto do livro novamente depois do marco e repetir a leitura das revisões | Reutiliza a revisão já consultada e devolve o estado conferido com o marco persistido. A validação inicial de pré-requisitos continua no servidor. |

### Medições no banco remoto

Amostra pequena e sintética, com a mesma conexão e caminho de código.
Tempo inclui rede; cada consulta observada levou aproximadamente 0,22–0,32 s.
Não é uma medição de CPU, plano SQL ou garantia de latência. Os números
anteriores de anotações foram capturados antes das alterações desta auditoria;
os de registros estão em `.tmp/segmentation-qa/records-before.json`.

| Operação | Antes | Depois | Requisições antes → depois | Escritas antes → depois |
| --- | ---: | ---: | ---: | ---: |
| Editar uma anotação pelo salvamento geral | 10,13 s | 4,41 s | 41 → 26 | 4 → 2 |
| Reenviar anotações sem mudança | 9,34 s | 2,17 s | 39 → 13 | 2 → 0 |
| Guardar conteúdo do registro sem mudança | 1,74 s | 1,21 s | 9 → 7 | 2 → 0 |
| Guardar as mesmas menções | 4,03 s | 2,80 s | 17 → 14 | 5 → 0 |
| Alterar menções | 4,11 s | 3,41 s | 17 → 16 | 5 → 2 |

No caminho específico de Segmentar, a conferência de regressão mediu:
salvar geometria 2,77 s / 13 chamadas; Confirmar 0,98 s / 4 chamadas;
Concluir página 1,22 s / 5 chamadas. Repetir Confirmar/Concluir não gravou
novos eventos. Excluir a última área levou 3,59 s / 16 chamadas, incluindo
realocação única dos filhos, exclusão e histórico. Linhas e palavras foram
preservadas; uma página vazia pôde ser concluída explicitamente.

Esses tempos medem operações do backend, sem somar renderização, atualização
do painel ou cliques. Salvar geometria, decidir sobre ela e concluir a página
continuam sendo operações diferentes. Um clique pode precisar das três;
somar seus tempos não demonstra gravação duplicada.

### Verificação e limites

- 131 testes do backend passaram, incluindo exclusão, histórico, ETag,
  validação documental, quórum, contribuições, paleografia e novas regressões.
- Testes de navegador cobrem falha/repetição de salvamento, recuperação
  500→412, conflitos, exclusão, confirmação em massa, permanência na imagem e
  foco de edição. Contadores verificam que mover vértices não recarrega o
  livro e que adicionar/excluir áreas atualiza a sequência uma vez.
- O teste territorial cobre criar/editar/excluir nomes e vínculos, sem
  recarregar a hierarquia, e preservação do item quando a exclusão falha.
- O teste de 30 confirmações textuais verifica uma única inserção de eventos
  e evidência independente por linha. Essa parte foi verificada com banco
  simulado; a tentativa de integração real foi bloqueada: o Supabase Auth
  retornou HTTP 500, `Database error creating new user`, ao criar uma conta
  descartável. Não foram atribuídos votos sintéticos a usuários reais.
- `images.physical_metadata` não existe no banco conectado. O endpoint
  devolve 503 indicando a migração 027. A otimização foi verificada em teste
  isolado; a integração desse endpoint não foi declarada aprovada.
- Os documentos descartáveis usados nos testes foram removidos e sua
  ausência conferida. Nenhum livro real foi alterado.

Comandos reproduzíveis:

```powershell
.venv\Scripts\python.exe scripts\audit-persistence.py
.venv\Scripts\python.exe scripts\check-persistence-performance.py --verify
.venv\Scripts\python.exe scripts\check-segmentation-save-performance.py --verify
node scripts/check-segmentation-batching.mjs
node scripts/check-segmentation-panel.mjs
node scripts/check-viewer-delete.mjs
node scripts/check-organization-persistence.mjs
```

`--verify-lines` no perfil geral testa adicionalmente confirmações textuais
reais; exige que a criação/remoção de contas descartáveis no Auth funcione.
Não envia convites ou e-mails. O erro de criação precisa de investigação dos
logs de Auth/Postgres para determinar a causa; triggers, constraints e
permissões são possibilidades, não um diagnóstico já confirmado.
Referência: [Supabase: erros ao gerenciar usuários](https://supabase.com/kb/troubleshooting/dashboard-errors-when-managing-users-N1ls4A).

### Custos que permanecem e próximo trabalho

1. O salvamento geral ainda precisa ler anotações e conteúdo associado da
   página para detectar conflitos e preservar versões. O caminho geométrico
   lê menos dados. Consolidar leituras/gravações em RPCs transacionais pode
   reduzir viagens de rede e proteger contra falha parcial entre chamadas.
   As alterações desta auditoria não tornam todas as operações atômicas.
2. A conclusão de uma passagem do livro e a classificação com continuidade
   dependem de pré-requisitos globais. Esse contexto não deve ser simplesmente
   retirado nem aceito do cliente. Agregados/versionamento por página no banco
   são o próximo passo para reduzir o trabalho sem perder essa validação.
3. Importação já usa RPC transacional; resolução de URL, limites e fonte
   autoritativa não são cópias de salvamento. Exportação de treino e rebuild
   do léxico são trabalhos globais explícitos, distintos do botão Confirmar.
4. CRUD simples de lugares/escribas e inscrições do site já usa escrita
   restrita ao item ou conflito idempotente. Não foi acrescentada uma consulta
   prévia a cada escrita apenas para comparar valores, pois isso poderia
   aumentar a latência de operações pequenas.
5. Não houve acesso a EXPLAIN, métricas de CPU/locks ou logs internos do
   Postgres nesta sessão. Índices e alterações de esquema exigem verificação
   específica; não se presume que a redução de chamadas prove sua adequação.
   Quando uma alteração exigir migração, o agente que a implementar aplica-a
   automaticamente e verifica o resultado via API, conforme `AGENTS.md`.
