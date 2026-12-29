# Publicação do LusoAncestry na Vercel

A Vercel serve a landing (`/site/`), o app Vite e a API FastAPI no mesmo
endereço HTTPS: **https://lusoancestry.vercel.app** (projeto `lusoancestry`).
O Supabase continua responsável pela autenticação, pelo banco e pelas imagens.
O site funciona 24 horas sem nenhum computador ligado.

## Como está montado

| Peça | Arquivo | O que faz |
| --- | --- | --- |
| Configuração | `vercel.json` | build do frontend, `/api/*` → Python, `/` → `/site/`, SPA nas demais rotas |
| API | `api/index.py` | expõe `app/backend/app/main.py` como função Python (3.12) |
| Dependências da API | `requirements.txt`, `pyproject.toml` | só o necessário para o servidor web |
| Kraken, torch, treino | `requirements-ml.txt` | **não** vão para a Vercel; rodam na máquina com GPU |
| Arquivos enviados | `.vercelignore` | lista de permissões: API, frontend, `src/database`, `src/segmentation`, landing |

Limites relevantes do plano gratuito: 300 s por requisição, 4,5 MB por corpo
de requisição, uso não comercial. Ao começar a cobrar, migrar para o Pro.

## Publicar uma nova versão

```powershell
npx vercel deploy --prod
```

O comando envia a pasta local (sem precisar de commit), compila na Vercel e
substitui a produção. Deploys anteriores ficam em **Deployments** e podem ser
promovidos de volta.

## Variáveis de ambiente (Settings → Environment Variables, Production)

`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
`SUPABASE_IMAGE_BUCKET`. Nunca versionar as chaves; o `.env` local é ignorado.

No Supabase, em **Authentication → URL Configuration**, `Site URL` e a lista de
redirecionamentos devem conter `https://lusoancestry.vercel.app` e
`https://lusoancestry.vercel.app/login`.

## O que não roda na Vercel

Segmentação automática (Kraken), leitura HTR e treino. Ficam para o worker
local com GPU, que processa em lote quando acionado. Até lá, essas ações
respondem com erro no site publicado; todo o resto (polígonos manuais,
correções, registros, Perícia, administração) funciona.

## Verificação rápida

1. `https://lusoancestry.vercel.app/health` → `{"status":"ok"}`.
2. `/api/workspace` sem sessão → 401.
3. Entrar com uma conta de teste, abrir uma página, editar um polígono, salvar e recarregar.

## IA (Kraken e treino) fora da Vercel

A Vercel não tem Kraken nem GPU. No site, os botões "Segmentar" e "Treinar no
meu PC" só enfileiram tarefas na tabela `ai_jobs` (migration 055). Para elas
rodarem, deixe aberto no PC com GPU:

    scripts\start-ai-worker.cmd

O worker usa o `.venv` com `requirements-ml.txt`, lê o `.env` da raiz
(SUPABASE_URL e a chave secreta) e grava o andamento na própria tarefa. O site
mostra "PC ligado" ou "PC desligado". Ctrl+C devolve a tarefa à fila.
