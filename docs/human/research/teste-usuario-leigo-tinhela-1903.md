# Avaliação como colaborador iniciante — Tinhela, 1903

O roteiro proposto é adequado com duas distinções: área física não é a unidade
documental; número de página/termo de abertura podem existir fora de um batismo.
Conferir o polígono não valida nome/data/local. O “Registro de Batismo” precisa de
texto principal explicitamente vinculado, inclusive se atravessar imagens.

A pergunta sobre local foi respondida pela usuária: pode usar a paróquia do livro
com confirmação explícita e origem “metadados do livro”. A implementação conserva
essa distinção e reabre a conferência quando os metadados mudam.

## Dúvidas simuladas e respostas da interface

| Como iniciante, eu perguntaria | Resposta implementada |
|---|---|
| O que é segmentar e como começo? | Introdução curta em quatro telas; corrigir, acrescentar e excluir marcações |
| Qual é o livro em que estou? | Contexto real do livro, período e local na primeira tela |
| Um selo ou número de página faz parte de qualquer batismo perto dele? | Não; exemplos e instruções distinguem componentes e vínculos explícitos |
| Como reconheço o parágrafo principal? | Exemplo esquemático de batismo com componentes separados e nome/data/local |
| Tenho de alterar uma área que já está certa? | Não; posso conferir e confirmar sem mover os vértices |
| Quanto texto deve caber no contorno? | Exemplo correto e incorreto; não cortar letras nem juntar o próximo registro |
| Onde classifico um Registro de Batismo? | Ação nomeada na primeira passagem, sem criar uma cópia de um registro já vinculado |
| Onde sinalizo a continuidade? | Botão com esse nome e escolha explícita do sentido |
| E se ainda não encontrei a outra parte? | Salvar pendente, sem contar como confirmação concluída |
| Apaguei a área errada; perdi a imagem? | Confirmação de exclusão, pixels preservados e Desfazer antes de salvar |
| Por que a fila ainda mostra a área apagada? | Explicação de exclusão local e botão para salvar/atualizar |
| A paróquia não está escrita; posso usar a do livro? | Origem selecionável, confirmação não pré-marcada e validação no backend |
| Troquei a origem do local; a confirmação antiga vale? | Não; o checkbox é desmarcado e exige nova conferência |

## Erros encontrados e corrigidos

1. Enter ao finalizar o polígono podia abrir e fechar imediatamente a janela
   de associação. O evento agora cancela a ação padrão antes de concluir.
2. Seletores não eram reconhecidos como campos em edição; atalhos globais
   podiam interferir na escolha. Foram excluídos desses atalhos.
3. A exclusão local podia levar a fila a selecionar uma área já removida da
   tela. Agora aguarda salvamento e atualização da fila.
4. Um vínculo ainda sem alvo escolhido não era um rascunho válido: é normalizado
   como pendente ao salvar sem confirmar, sem criar vínculo fictício.
5. A atualização da assinatura geométrica podia limpar escolhas de continuidade
   durante o salvamento. As escolhas locais são preservadas nessa atualização.

## Evidência e limites

`scripts/check-novice-journey.mjs` usa conta comum, livro e pessoas fictícios,
API interceptada e navegação real em Chrome. Percorre introdução, voltar,
tela estreita, exclusão/cancelamento/desfazer, classificação do registro,
continuação sem alvo, desenho de quatro vértices, Enter, associação explícita
do texto principal, recusa de confirmação incompleta e origem da paróquia. Conferências parciais sobrevivem ao recarregamento no mesmo navegador, conta e snapshot; não contam como validação enviada. Mudanças de geometria/vínculo limpam essas conferências.
Não grava esses exemplos no banco real.

`tests/test_region_workflow.py` verifica a origem dos metadados no backend,
paróquia ausente/divergente, checkbox não confirmado e invalidação após mudança
do contexto. Os testes existentes continuam cobrindo grafo, fila, falha de
salvamento e isolamento de contas.

Não é uma alegação de que todos os limites de todas as aplicações foram testados.
Este ciclo cobre entrada no livro, áreas e composição. OCR, treino, mapas,
administração, carga pública, navegadores diferentes e duas contas concorrentes
no banco real são ciclos separados. A integração transacional da 043 deve ser
aceita após sua aplicação manual, conforme AGENTS.md.

## Próximos pontos a observar com pessoas reais

- Tempo para distinguir a moldura do registro do seu texto principal;
- se nomes técnicos nas categorias ainda exigem um glossário contextual;
- reencontro do destino quando a outra imagem ainda não foi classificada;
- necessidade de apresentação de duas imagens lado a lado para continuidade;
- abandono por excesso de passos, sem reduzir a revisão obrigatória;
- legibilidade dos exemplos em telas pequenas e com ampliação do navegador.


Verificação adicional de integração (somente leitura): a API real retornou
17 imagens e a sequência retornou 112 áreas; as tabelas da revisão individual
estão disponíveis. Não executamos confirmações fictícias no banco do acervo.
As mutações, a origem do local e os limites de interação foram exercitados nos
testes isolados. O aceite transacional/concorrrente real ainda deve usar um
livro de homologação identificado, sem misturar exemplos ao acervo histórico.
