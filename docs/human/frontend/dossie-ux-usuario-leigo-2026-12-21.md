# Dossiê UX — navegação como usuário leigo

**Data:** 21 de dezembro de 2026 · **App:** localhost:5173 (conta Luísa, nível Vinho/Administração)
**Método:** percorrer Início → Acervo → livro → Segmentar → Lapidar → Contextualizar → Vila → Perfil → Aprender → Comunidade, anotando o que impede ou confunde um usuário sem contexto técnico.

---

## A. Bloqueadores e confusões graves

### A1. Contextualizar não mostra o manuscrito
A tela `/contextualizar/:recordId` exibe apenas o texto validado e a ficha. A especificação
(`docs/human/product/etapas-e-niveis-de-contribuicao.md`) exige texto **ao lado da ficha e da imagem**,
com retorno à fonte. Não há nenhuma imagem ou botão para abrir o recorte da linha.
O usuário é obrigado a decorar o texto ou sair da tela para conferir.

### A2. "Informações essenciais" duplica "Outras informações"
No registro "Batismo de Manoel dos Reis", Batizado, Sexo e Legitimidade aparecem
**idênticos nas duas seções**. Ou é bug de agrupamento, ou o usuário não entende
por que a mesma informação está em dois lugares.

### A3. Botão "Tabelas" expõe consultas do banco a qualquer usuário
No cabeçalho de todas as páginas há um botão **Tabelas** que lista as tabelas do
Supabase consultadas (`public.baptism_record_content`, `public.collections`, …).
É ferramenta de depuração de desenvolvedor visível para leigos.

### A4. Nomes de registros inconsistentes entre telas
- Lista do Lapidar: "Batismo Nº 2", "Batismo de Joze Manoel — 14/02/1889 — Santa Valha", "Batismo Nº 10" (este com "sem página / sem linhas", sem explicação).
- Contextualizar usa "Batismo de Manoel dos Reis — 06/01/1889 — Santa Valha" (melhor formato).
- Títulos vazam grafia literal ("Joze") misturada a nomes normalizados.

### A5. Componentes duplicados sem identificação de página/continuação
No Lapidar, "Componentes" lista **Assinatura 3× e Parágrafo principal 2×** sem dizer
em qual página cada um está nem qual é continuação do outro. No Índice, os headings
"ASSINATURA" e "PARÁGRAFO PRINCIPAL" se repetem e só o número da linha distingue.

### A6. Nível e instruções não batem com a conta
- Nas páginas de etapa aparece "ADMINISTRAÇÃO" + instrução de Vinho ("Comparar leituras · Fixar gabarito").
- O perfil diz "Nível da conta: Vinho — Conta de administração", mas "Função: Administração".
- Três conceitos (nível de contribuição, função administrativa, tutorial "toda conta começa Videira") sem explicação de como se relacionam.

---

## B. Jargão e controles crípticos

### B1. Seletor "Função" mistura tipo de registro e função da área
Opções numa lista só: "Registro paroquial", "Termo de abertura", "Índice do livro",
"Título da capa" **junto** de "Parágrafo principal", "Assinatura", "Selo", "Nota marginal".
A especificação separa tipo de unidade documental de função da região — a UI não.

### B2. Confirmação críptica no Segmentar
Grupo "Confirmar" com botões **"Esta ↵"**, "Por área", "Página toda". "Esta" com seta
não diz o que confirma; "Página toda" parece irreversível.

### B3. Etapas travadas sem explicação
Áreas → Linhas → Palavras aparecem como "Pendente" desabilitado. Nada diz
**por que** Linhas está bloqueada (falta confirmar áreas?) nem o que destrava.

### B4. Comando de desenvolvedor exposto
No livro: "PC desligado. Para a IA trabalhar, abra `scripts\start-ai-worker.cmd` no seu PC."
Jargão de terminal e caminho Windows para um usuário leigo (e irrelevante no site/Vercel).

### B5. "Treino" sem contexto
Painel mostra "Pronta para o treino · 10/10" ou "Falta confirmar o contorno · 2/10".
O que é o "peso"? Por que 10? Conecta com a regra de validação (≥10) mas nada explica.

### B6. Toolbar ambígua no Lapidar
"Selecionar linha", "Mover imagem", **"Linhas de base"** e **"Polígonos das linhas"**
(dois controles de visualização sobrepostos e confusos), "Áreas do registro",
"Enquadrar registro". "Linhas de base" não é termo usado no resto do app.

### B7. Pluralização crua "(s)"
"página(s) 3", "0 registro(s), 4 linha(s)", "registro(s)" em listas. Parece log de API.

### B8. Timestamp técnico
"Continuar de onde parou: Batismos de 1889 · página 2 (21/12/2026, 16:51:08)".

### B9. Status de página sem legenda
Livro mostra páginas como "Anotada" sem explicar o que isso significa
(anotada por quem? completa?). Na lista de Segmentar, **todas** as páginas dizem
"Proposta da IA para conferir" mesmo as já revisadas — não reflete progresso.

### B10. "Dúvida" e "Pular" fundidos
"Pular / Dúvida" num botão só: pular sem marcar dúvida e marcar dúvida são
decisões diferentes na especificação (dúvida segue visível como pendência coletiva).

---

## C. Qualidade do texto exibido

### C1. Artefatos "_" na transcrição
"Egre_", "bapti_", "n'", "Joaqui_", "Do_", "se_", "fre_", "The_", "eoi_".
Provável hifenização de fim de linha vazando para o texto. Se essas linhas forem
validadas, o erro entra no gabarito.

### C2. Linhas pendentes exibem o lixo da IA como texto
No Índice do Lapidar, linhas "pendente" mostram "aera jernalura, natuvas derta…"
(idêntico à proposta da IA). Não está claro o que é texto vigente vs. proposta —
o painel de revisão mostra "Texto da linha" editável já preenchido com o lixo.

### C3. Gênero placeholder
"Jornaleiro(a)", "Legítimo(a)" — leitura de leigo estranha; deveria ser
"Jornaleiro" conforme o manuscrito ou campo normalizado separado.

### C4. Data quebrada no Início
"5 de dez. de 2026 a 17 de dez. de 2026" — formatação de período inconsistente.

### C5. Título do registro muda de formato
"Batismo de Joze Manoel, 14/02/1889" (cabeçalho do Lapidar) vs.
"Batismo de Joze Manoel — 14/02/1889 — Santa Valha" (lista) vs.
"Batismo de Manoel dos Reis — 06/01/1889 — Santa Valha" (Contextualizar).

---

## D. Fluxo e navegação

### D1. A Vila não está no menu
`/village` é a "recompensa" do trabalho mas não aparece na navegação principal
(Início, Acervo, Comunidade, Aprender, Conta). Só se chega por "Ver na vila"
dentro do Contextualizar. Na prática, a vila abre **vazia e sem explicação**:
"Freguesia" desabilitada sem valor, título "—", métricas "—", slider de ano
com 1900/1950 confuso. Nenhum empty state diz o que falta.

### D2. Muitas telas só por URL
~30 rotas (qualidade, perícia, geografia, missão, escrivães, treinamento, curadoria,
admin, modelos, experimentos, configurações-placeholder) não têm entrada de menu.
"Configurações", "Modelos", "Experimentos" são PlaceholderPage.

### D3. Home com tarefa que não resolve
"Minha próxima atividade" ficou em "Procurando sua próxima tarefa…" durante toda
a navegação. Ou a busca falha, ou o loading é infinito — para o leigo, é um CTA morto.

### D4. "Sair do tutorial" leva a /contributions
Destino inesperado; deveria voltar ao workspace ou à etapa sugerida.

### D5. Reordenação de linhas invisível
No Lapidar, linhas podem ser arrastadas ("Arrastar linha para esta ou outra área"),
mas não há alça, botão ou dica visual — recurso indescobrível.

### D6. Correção por palavra ausente no Lapidar
A especificação prevê a Videira clicar numa palavra e confirmar só ela (peso 2).
Na tela só há edição do texto da linha inteira + "Confirmar". Não encontrei
seletor de palavra/ocorrência.

### D7. Sem feedback de consequência
"Confirmar" não mostra peso, votos atuais, nem "faltam X para validar".
O usuário não sabe o efeito da ação nem o que acontece depois.

### D8. Dialog de contexto questionável
Ao abrir o livro aparece "Este é um livro de batismos — Atente ao nome do batizado,
a data e ao local." Sem dizer por que aquilo importa ali nem se pode desativar.

### D9. Comunidade vazia sem convite
"Nenhuma discussão encontrada." sem CTA para criar a primeira.

### D10. Estados de IA dependentes do PC local
"PC desligado" no livro e worker local conflitam com a narrativa do site em produção;
o leigo não sabe se deve instalar algo.

---

## E. O que funcionou bem

- Tutorial inicial claro, com metáfora do padre e níveis explicados.
- Navegação Segmentar → Lapidar → Contextualizar consistente entre telas.
- Contextualizar bloqueado mostra o motivo ("Todas as linhas de texto precisam estar validadas").
- Progresso por livro/página/registro visível.
- "Ajustar contorno" no Lapidar leva de volta ao Segmentar (retorno à fonte).

---

## Sugestão de ordem de ataque

1. **A1+A2** — Contextualizar sem imagem e seções duplicadas (bloqueia a etapa final).
2. **A3** — esconder "Tabelas" fora de dev/admin.
3. **A4+A5+C5** — padronizar nomes de registros e identificar página/continuação dos componentes.
4. **C1** — investigar e limpar artefatos "_" antes que contaminem gabaritos.
5. **B1+B2+B3** — vocabulário das ações de Segmentar (função × tipo, "Esta ↵", gates).
6. **D1+D3** — Vila no menu + empty state; resolver "próxima atividade".
7. **D6+D7** — correção por palavra e feedback de peso/validação.
8. Resto do bloco B/C/D em rodada de copy/UX.
