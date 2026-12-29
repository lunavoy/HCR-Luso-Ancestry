# Processo de planejamento e entrega do produto

## Objetivo

Usar o mesmo ciclo para cada funcionalidade ou conjunto pequeno de funcionalidades. O ciclo transforma uma ideia em uma entrega verificável e deixa explícitos os limites, as dúvidas e os riscos que ainda precisam de decisão. Uma feature só avança quando os critérios da etapa atual foram registrados.

Este processo complementa os documentos de entregáveis em `docs/human/deliverables/`. Cada arquivo de entregável descreve uma feature. Este documento descreve como descobri-la, avaliá-la, implementá-la e aprender com seu uso.

## Ciclo

```text
Ideia → Descoberta → Viabilidade e limites → Especificação → Implementação
  ↑                                                          ↓
Aprendizado ← Uso e suporte ← Verificação e liberação ← Aceite
```

O ciclo pode voltar a uma etapa anterior sempre que surgirem novas evidências, uma decisão mudar ou um critério falhar. Não se apaga a decisão antiga. Registra-se a nova decisão, a data e o motivo.

## Etapas e saídas obrigatórias

### 1. Ideação

**Pergunta:** Que necessidade ou oportunidade queremos explorar?

Registre a ideia em linguagem simples, quem pode se beneficiar, o problema observado e a hipótese de benefício. Liste possibilidades sem assumir que já são requisitos. Anote ideias relacionadas para avaliação posterior.

**Saída:** uma ficha curta de ideia, ainda sem compromisso de implementação.

**Avança quando:** a pessoa responsável pelo produto escolhe uma ideia para descoberta e define quem será consultado ou que evidência será buscada.

### 2. Descoberta de usuários e contexto

**Pergunta:** Como as pessoas tentam resolver isso hoje e o que esperam que aconteça?

Descreva os perfis de usuário e seus objetivos. Percorra o fluxo do ponto de vista do usuário, incluindo erros prováveis, dúvidas, abandono, necessidades de acessibilidade, dispositivos e situações de conexão lenta. Diferencie o que foi observado do que é hipótese. Quando possível, valide com conversa, teste de protótipo, suporte recebido ou dados de uso.

**Saída:** problema delimitado, fluxo do usuário, hipóteses e evidências, incluindo necessidades que ficaram sem resposta.

**Avança quando:** está claro para quem é a feature, que tarefa ela ajuda a concluir e como saberemos se foi compreendida e útil.

### 3. Viabilidade, limites e impactos

**Pergunta:** O que pode impedir, restringir ou tornar inadequada esta solução?

Analise as dimensões aplicáveis antes de fechar o escopo:

- **Produto e escopo:** o que entra nesta versão, o que fica para depois e quais dependências existem.
- **Técnica e operação:** volumes esperados, desempenho, falhas parciais, recuperação, custos, armazenamento, observabilidade e compatibilidade.
- **Dados e segurança:** dados pessoais ou sensíveis, permissões, isolamento entre usuários, retenção, exclusão, cópias de segurança, abuso e exposição acidental.
- **Privacidade e legislação:** finalidade e base para tratar dados, direitos das pessoas, licenças e direitos sobre imagens/documentos, termos aplicáveis, jurisdições e necessidade de aconselhamento profissional.
- **Conteúdo e integridade histórica:** incerteza, proveniência, correções divergentes, representação de inferências e prevenção de afirmações sem fonte.
- **Uso e acessibilidade:** erros previsíveis, linguagem, teclado, leitores de tela, contraste, telas pequenas e alternativa quando recursos avançados não funcionam.
- **Dependências externas:** fornecedores, APIs, limites de uso, disponibilidade, termos e plano para indisponibilidade.

Para cada limite ou risco, registre impacto, probabilidade quando estimável, mitigação, responsável e estado. Classifique como resolvido, aceito com justificativa, pendente ou impeditivo. Não invente uma conclusão legal. A IA pode ajudar a listar perguntas e localizar fontes, mas decisões jurídicas relevantes precisam de revisão por pessoa qualificada na jurisdição aplicável.

**Saída:** registro de limites, impactos, dependências, perguntas em aberto e decisões requeridas.

**Avança quando:** não há impedimento sem responsável e plano. Itens jurídicos, de privacidade ou segurança que possam alterar a concepção foram avaliados antes de congelar o escopo.

### 4. Especificação e critérios de aceite

**Pergunta:** O que exatamente deve acontecer para usuário e sistema?

Escreva o fluxo principal, estados vazios, carregamento, sucesso, erros e recuperação. Especifique entradas, saídas, validações, permissões, limites numéricos, estados persistidos, mensagens e comportamento diante de dados inválidos ou incompletos. Inclua critérios observáveis e testáveis, dados de exemplo e dependências de migração ou configuração. Ligue cada critério às decisões e riscos relevantes.

Os limites pertencem à especificação da feature, mesmo quando ela tem um documento próprio de “limites e regras”. Se um limite depender de decisão posterior, deixe isso explícito e impeça que o critério correspondente seja tratado como aprovado.

**Saída:** documento de entregável atualizado, critérios de aceite, decisões registradas e plano de verificação.

**Avança quando:** produto e implementação entendem os mesmos resultados esperados, e cada critério pode ser verificado sem interpretação subjetiva.

### 5. Implementação

**Pergunta:** A solução segue o escopo aprovado e preserva o comportamento esperado?

Implemente em mudanças pequenas, seguindo as instruções do repositório e a semântica de domínio. Atualize o documento se a implementação revelar um requisito ausente, uma restrição real ou uma mudança de decisão. Não transforme uma hipótese em comportamento definitivo sem registrá-la.

**Saída:** implementação revisável, documentação coerente e lista de critérios ainda não verificados.

**Avança quando:** a implementação está pronta para ser verificada contra os critérios e os limites acordados.

### 6. Verificação e aceite

**Pergunta:** A feature funciona nos casos esperados e nos casos de falha relevantes?

Verifique cada critério de aceite pelos pontos de entrada normais. Cubra os casos válidos, inválidos, extremos e permissões relevantes, além das falhas e da recuperação previstas no escopo. Revise o fluxo com perspectiva de usuário, incluindo compreensão das mensagens e acessibilidade aplicável. Confirme migrations, configuração, dependências externas e compatibilidade com dados existentes quando pertinentes.

Registre o resultado por critério como aprovado, reprovado ou não verificado, com evidência e responsável. “Não verificado” não equivale a aprovado.

**Saída:** aceite documentado, pendências visíveis e decisão de liberar, corrigir ou voltar ao planejamento.

### 7. Liberação e acompanhamento

**Pergunta:** Conseguimos perceber se a feature funciona em uso real e responder a problemas?

Defina a forma de liberação, sinais de saúde, métricas úteis, canal de suporte e procedimento de reversão compatíveis com o risco. Colete apenas os dados de uso necessários e definidos na revisão de privacidade. Observe erros, dúvidas e resultados do usuário. Uma liberação gradual pode ser usada quando reduzir o impacto de uma falha.

**Saída:** feature disponível conforme o plano, com responsável, sinais de acompanhamento e caminho de suporte ou reversão.

### 8. Aprendizado e próximo ciclo

**Pergunta:** O resultado confirmou a hipótese e o que devemos mudar?

Compare o resultado observado com a hipótese inicial. Reúna feedback, problemas, métricas e mudanças de contexto. Decida continuar, ajustar, ampliar, substituir ou retirar a feature. Abra novas fichas para trabalhos adicionais, em vez de ampliar silenciosamente o escopo entregue.

**Saída:** decisão registrada e novas ideias ou mudanças encaminhadas à etapa de ideação ou descoberta.

## Papéis e uso de IA

Uma mesma pessoa pode exercer mais de um papel em um projeto pequeno, mas cada decisão deve ter um responsável humano identificado.

| Papel | Responsabilidade |
| --- | --- |
| Responsável pelo produto | Prioriza, define o problema, resolve conflitos de escopo e aceita o resultado. |
| Pesquisador de usuário | Investiga objetivos, comportamento, barreiras e evidências de uso. Pode ser acumulado pelo responsável pelo produto. |
| Revisor técnico | Avalia arquitetura, esforço, dados, segurança, desempenho, operação e recuperação. |
| Revisor jurídico e de privacidade | Avalia perguntas legais e de tratamento de dados na jurisdição aplicável. A revisão jurídica final é humana e qualificada quando necessária. |
| Implementador | Constrói a solução, atualiza documentação técnica e aponta divergências entre plano e realidade. |
| Verificador | Confere critérios e registra evidências. Idealmente, outra pessoa revisa fluxos de maior impacto. |
| IA | Ajuda a gerar alternativas, encontrar lacunas, estruturar perguntas, resumir evidências, revisar critérios e apoiar código. Não aprova sozinha requisitos, legalidade, segurança, qualidade histórica ou liberação. |

Use a IA com um pedido delimitado por etapa. Informe contexto, documentos de referência, restrições, perguntas que deve responder e formato da saída. Peça que separe fatos fornecidos, inferências, hipóteses e dúvidas. A pessoa responsável revisa a resposta e registra quais sugestões foram aceitas ou descartadas e por quê.

## Ficha reutilizável de feature

Copie esta ficha para cada feature ou conjunto coeso de entregáveis.

```markdown
# [ID] — [Nome da feature]

Estado: ideia | descoberta | limites | especificação | implementação | verificação | liberada | aprendizado
Responsável pelo produto:
Data da última revisão:
Versão/entrega:

## Necessidade e hipótese
- Usuário e objetivo:
- Problema observado:
- Hipótese de benefício:
- Evidência e fonte:
- Hipóteses ainda não validadas:

## Fluxo do usuário
- Pré-condições:
- Caminho principal:
- Erros e recuperação:
- Estados vazios/carregamento:
- Acessibilidade e dispositivos:

## Escopo
- Incluído:
- Fora desta versão:
- Dependências:

## Limites e impactos
| Dimensão | Limite, risco ou pergunta | Impacto | Mitigação/decisão | Responsável | Estado |
| --- | --- | --- | --- | --- | --- |
| Produto | | | | | |
| Técnica/operação | | | | | |
| Dados/segurança | | | | | |
| Privacidade/legislação | | | | | |
| Integridade histórica | | | | | |
| Uso/acessibilidade | | | | | |
| Dependência externa | | | | | |

## Critérios de aceite
- [ ] Dado [contexto], quando [ação], então [resultado verificável].

## Verificação e liberação
- Evidência por critério:
- Itens não verificados:
- Sinais de acompanhamento:
- Suporte e reversão:
- Decisão de aceite, responsável e data:

## Decisões e histórico
| Data | Decisão ou mudança | Motivo/evidência | Responsável |
| --- | --- | --- | --- |
```

## Regra de conclusão

Uma feature só pode ser marcada como concluída quando os critérios de aceite foram verificados ou quando as exceções estão explicitamente aceitas, com responsável e justificativa. Limites relevantes, dúvidas jurídicas ou de privacidade, falhas de segurança e comportamento do usuário não podem desaparecer apenas porque o código foi implementado. Pendências que não bloqueiam a versão devem ter responsável e próximo passo registrados.
