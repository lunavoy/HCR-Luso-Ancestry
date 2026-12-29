# Notas do projeto — comandos essenciais

## Backend (FastAPI/Uvicorn, porta 8000)

**Sempre** subir pelo script, nunca `python -m uvicorn` direto:

```powershell
# terminal 1 — backend (mata qualquer processo antigo na 8000 antes de subir)
scripts\start-backend.cmd
# ou: powershell -ExecutionPolicy Bypass -File scripts\start-backend.ps1
```

- O interpretador correto é `F:\teste\.venv\Scripts\python.exe`. O Python do
  sistema NÃO tem as dependências do projeto.
- `.venv\Scripts\python.exe` no Windows é um launcher: ele aparece na lista
  de processos junto com um filho `Python312\python.exe` com a mesma
  command line. **Isso é UM servidor só**, não um duplicado — não mate o
  filho achando que é processo extra.
- Sintoma de backend velho na porta: rotas novas dão 404, endpoints
  antigos dão 500, ou `WinError 10048` ao subir. Correção: rodar o script
  (ele libera a porta e mata uvicorns residuais).

## IA (Kraken) — worker com GPU

- Quem roda o Kraken é o worker: `F:\teste\.venv\Scripts\python.exe scripts\ai_worker.py`.
  Deixar **um** worker aberto; reiniciar depois de mudar código ou `.env`.
- O backend local também só enfileira (`AI_EXECUTION=queue` no `.env`), como
  o site na Vercel. Sem worker ligado, nada é segmentado.
- A GPU é escolhida sozinha (`segmentation.kraken.device()`); `KRAKEN_DEVICE=cpu`
  força o processador. Modelo de leitura: `KRAKEN_OCR_MODEL` no `.env`.

## Frontend

```powershell
cd app\frontend
npm run dev    # Vite
npx tsc --noEmit   # typecheck
npx vite build     # build de produção
```

## Migrations Supabase

O agente que edita o projeto aplica automaticamente as migrations necessárias
no projeto Supabase configurado e verifica o resultado via API. Não orientar
aplicação manual pelo SQL Editor. Se o ambiente não tiver conexão ou credenciais
disponíveis, reportar o bloqueio e não declarar a migration aplicada.

## Semântica documental

Antes de alterar o projeto, ler `docs/ai/AGENT_CONTEXT.md` e
`docs/ai/context.json`.

Seguir `docs/human/algorithms/segmentacao-semantica.md` nos modelos, processamento, comentários
e textos da interface. Na interface dizemos **área** (nunca «região»): um
polígono com limite próprio (no banco continua a tabela `regions`). O
**registro paroquial** é a área inteira de um batismo, casamento ou óbito
(função `record`); o tipo vem dos metadados do livro e não se repete na
imagem nem no painel. Parágrafo principal (`main_text`, exigido: nele estão
nome, data e local), número, título, assinatura, selo e notas são
**sub-áreas**, com linhas e palavras próprias e associação explícita por
`record_id`. Unidade documental pode reunir várias áreas e atravessar páginas.
A Videira só vê, na camada Áreas, os registros paroquiais e as áreas sem função.
Não confundir `parent_id`, proximidade ou contenção com pertencimento
documental. Separar detecção, classificação, associação e validação.
