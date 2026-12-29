# Plano: primeira missão da Videira — "Traga um antepassado para a vila"

Estado: **implementado** (2026-12-02): migration 056, `api/missions.py`, página `/missao`, modo missão no editor, mapa aberto à Videira com "Visitar a vila" e placa na igreja da vila.

## Objetivo

Dar ao voluntário do nível **Videira** (o mais básico) uma sequência curta e
guiada de tarefas sobre **um único registro de batismo**, que termina com uma
recompensa visível: **o boneco 3D do batizado aparece na igreja principal da
vila**, com o nome dele e as contribuições que o voluntário fez para
trazê-lo até ali.

Cada tarefa usa telas que já existem, só que **reduzidas ao essencial**: um
registro, poucas opções, um botão principal e a confirmação de que acertou.

## A jornada em 6 passos

O voluntário vê sempre uma faixa no topo com os 6 passos (✓ feito, ● agora,
○ depois) e a frase do que fazer agora. Ele não escolhe a página: o sistema
entrega o **próximo batismo disponível** de um livro de batismos já
segmentado pela IA.

| # | Passo | O que o voluntário faz | Como sabe que acertou |
|---|---|---|---|
| 1 | **Contornar o registro** | Ajusta o contorno da área para cobrir o batismo inteiro, sem a margem e sem o registro vizinho. | O contorno fica verde e aparece "Registro delimitado". |
| 2 | **Dizer o que é** | Escolhe a etiqueta **Registro de Batismo** e marca a área de **texto principal**. | Selo "Batismo · texto principal" na área. |
| 3 | **Conferir as linhas** | Para cada linha: "Está certa" ou corrige quando a faixa **sangra** para a linha de cima/baixo ou para fora do registro. | Contador "Linha 4 de 12"; a página só avança com todas conferidas. |
| 4 | **Conferir as palavras** | Olha se cada palavra tem o seu contorno; ajusta os que cortam letras ou juntam duas palavras. | "Todas as palavras conferidas". |
| 5 | **Encontrar 3 informações** | Clica nas palavras do texto que dizem: **nome do batizado**, **local do batismo**, **data do batismo**. | Cada informação fica com uma cor e aparece numa ficha ao lado. |
| 6 | **Escrever a data certa** | A data aparece como está escrita ("dezenove dias do mez de janeiro de mil novecentos e tres"); o voluntário escreve **19/01/1903** em três campos (dia, mês, ano). | O sistema mostra "19 de janeiro de 1903 · data reconhecida". |

**Final — a recompensa:** tela de parabéns → botão **"Ver na vila"** → Mapa →
o voluntário procura a freguesia → **"Visitar a vila"** → a câmera abre no
largo da igreja principal, onde está o boneco do batizado com uma placa:

> **José Maria** · batizado em 19/01/1903 em Tinhela
> Trazido à vila por *Luísa* — 1 registro delimitado · 12 linhas · 87 palavras · 3 informações

## Orientação em cada passo (o mais fácil possível)

- **Um passo de cada vez:** o painel da direita mostra só o passo atual (já é
  assim na etapa de áreas; o mesmo padrão vale para os demais).
- **Imagem focada:** a imagem já abre ampliada no registro da missão; o resto
  da página fica escurecido.
- **Exemplo antes de fazer:** cada passo abre com um "mostre-me" de 5 segundos,
  usando o batismo de José Maria do tutorial (`components/tutorial/practice.ts`),
  que já tem respostas revistas.
- **Erros comuns com desenho:** no passo 3, a dica mostra uma linha
  "sangrando" (pegando o traço da linha de baixo) ao lado de uma linha certa.
- **Nada de jargão:** "contorno", "linha", "palavra", "informação". Nunca
  "polígono", "baseline", "menção" ou "entidade".
- **Pode parar e voltar:** o progresso fica salvo; a faixa dos 6 passos mostra
  onde parou (a "Próxima contribuição" já guarda isso).

## O que já existe e o que falta

| Passo | Já existe | Falta |
|---|---|---|
| 1–2 | Etapa **Áreas** do editor (`SegmentationPanel`), registro com `main_text` obrigatório (`document_semantics`), tipos de registro. | **Modo missão**: um registro só (não a página toda), etiqueta com 2 opções (Batismo / Outro), confirmação "Registro delimitado". |
| 3 | Etapa **Linhas** e `ConfirmLines`; quórum de geometria. | Filtrar as linhas da missão (`region.record_id`); dica visual de linha sangrando; recorte ampliado da linha. |
| 4 | Etapa **Palavras**. | Filtrar pelo registro; botão "todas certas". |
| 5 | Menções (`PUT /api/records/{id}/mentions`) e campos `baptized_given_name`, `place`/`parish`, `event_datetime`; exercício igual no tutorial (`LABELS`). | A rota de menções é só do nível **Vinho**. Criar `PUT /api/records/{id}/basics`, aberta à Videira, que aceita **só** esses 3 campos e grava como menção humana. Tela "Encontrar 3 informações" (clicar palavras → ficha). |
| 6 | `parse_pt_datetime` já entende ISO e datas numéricas; a Vila usa `event_datetime` para a data. | Campo normalizado `record_content.event_date` (tipo `date`), mantendo o texto original em `event_datetime`. Três caixas dia/mês/ano com validação (1500–1950, data existente). A Vila passa a preferir `event_date`. |
| Final | **Vila dos antepassados 3D** (`/village`): pessoas por freguesia, casas em espiral a partir da igreja, personagens desbloqueados por quem ajudou (`helped`). Mapa com freguesias, brasões e progresso. | O Mapa é só da administração: abrir em **modo leitura** para a Videira. Botão "Visitar a vila" no painel da freguesia → `/village?place=…&focus=church`. Na vila: câmera no largo, **boneco do batizado junto à igreja** com placa (nome, data, local) e "Trazido por" + contagem das contribuições do voluntário naquele registro. |

### Como o batizado vai parar na vila certa

A Vila já associa cada pessoa a uma freguesia: local de nascimento, ou, na
falta dele, a **paróquia do registro de batismo** em que é a pessoa referida.
Para não depender do voluntário, o `parish_id` do registro é preenchido
automaticamente a partir da coleção do livro (as coleções já são "tipo +
freguesia"). O "local do batismo" que o voluntário encontra no texto fica
registrado como transcrição e serve para conferência.

### Contribuições mostradas na placa

Tudo já é gravado com o autor: áreas e linhas validadas
(`line_validation_events`), palavras alteradas e as 3 informações. A placa
soma só o que **este voluntário** fez **neste registro**.

## Mudanças por arquivo (resumo)

| Onde | Mudança |
|---|---|
| `supabase/migrations/056_videira_mission.sql` | `record_content.event_date date`; tabela `missions` (user_id, record_id, step, started_at, completed_at) com RLS por usuário. |
| `app/backend/app/api/missions.py` (novo) | `GET /api/missions/next` (próximo batismo segmentado sem missão), `GET/PUT /api/missions/{id}` (passo atual), `PUT /api/records/{id}/basics` (3 campos + data normalizada). |
| `app/backend/app/core/auth.py` | Liberar à Videira: as rotas de missão, `GET /api/map/*` e `GET /api/village/*` (leitura). |
| `app/backend/app/api/village.py` | Preferir `event_date`; devolver `contributors` (nome + contagens) por pessoa; marcar o personagem da missão como desbloqueado. |
| `app/frontend/src/pages/MissionPage.tsx` (novo) | Faixa dos 6 passos + roteamento para o editor em modo missão e para a tela das 3 informações. |
| `ViewerPage` / `SegmentationPanel` | Prop `mission` (record_id): foco, filtro e textos de cada passo. |
| `components/mission/BasicsForm.tsx` (novo) | Clicar palavras → nome, local, data; campos dia/mês/ano. |
| `MapPage` / `AppSidebar` | Mapa visível em modo leitura para todos; botão "Visitar a vila". |
| `VillagePage` / `village/*` | Abrir focado na igreja; placa do boneco com "Trazido por". |
| `tests/` | Videira não acessa campos além dos 3; data inválida recusada; o batizado aparece na freguesia da coleção; contagens da placa. |

## Ordem de implementação

1. **Passos 5 e 6** (`basics` + data normalizada): é o que gera a pessoa e a data — sem isso não há boneco.
2. **Recompensa**: mapa em leitura, "Visitar a vila", foco na igreja, placa com contribuições.
3. **Modo missão no editor** (passos 1–4), reaproveitando as etapas atuais filtradas por registro.
4. **Faixa dos 6 passos**, "mostre-me" de cada passo e mensagem de parabéns.
5. Teste com 2 ou 3 voluntários reais e ajuste de textos.

## Pré-requisito

Os livros precisam estar **segmentados pela IA** antes (áreas, linhas e
palavras propostas), porque a Videira corrige, não desenha do zero. Isso já
pode ser feito pela administração: botão **"Segmentar o livro inteiro"** na
página do livro, com o PC rodando `scripts\start-ai-worker.cmd`.

## Fora deste plano

- Outros tipos de registro (casamento, óbito) e mais campos (pais, padrinhos):
  ficam para os níveis Cacho e Vinho.
- Deduplicação de pessoas entre registros.
- Avatar personalizável do próprio voluntário na vila.
