# Plano: treino com imagens remotas (DigitArq), sem guardar imagens

Estado: **implementado** (2026-12-02) como fila genérica `ai_jobs` (migration 055),
que também serve à segmentação. Worker: `scripts/start-ai-worker.cmd` → `scripts/ai_worker.py`.

## Problema

Os livros da v1.0 (Santa Valha, 1889–1903) são importados por URL: o banco
guarda metadados, `source_url` e `sha256` de cada página, mas **não** a imagem
(`storage_path` vazio). O treino hoje só aceita linhas cuja página tem imagem no
Supabase Storage:

- `app/backend/app/api/training.py` → `_eligible()` exige `storage_bucket` e `storage_path`;
- `src/recognition/htr/training/export_supabase.py` → `eligible_reserved_lines()`
  filtra pelo mesmo critério e baixa com `client.storage.from_(bucket).download(path)`.

Resultado: nenhuma linha dos livros importados por URL pode treinar a IA.

## Decisão

As imagens **continuam sem ser guardadas** (nem no Supabase, nem no site).
Um **worker de treino no PC com GPU** baixa do DigitArq só as páginas
necessárias, recorta as linhas, treina e **apaga os arquivos no fim**. O banco
continua a ser a fonte de verdade (polígonos, textos, validações, execuções).

## Fluxo do worker

```
[botão "Treinar" no app]  →  training_jobs (fila no Supabase, status=queued)
                                     │
                     worker no PC (polling, só quando ligado)
                                     │
 1. Reservar o job (status=running, worker_id, heartbeat)
 2. Selecionar linhas elegíveis (critério novo, abaixo)
 3. Agrupar por página → baixar cada imagem de source_url para pasta temporária
 4. Conferir sha256 da imagem == images.sha256 (diferente → pular página e registrar)
 5. Recortar cada linha pelo polígono (crop_box já existe) → PNG + texto
 6. Montar dataset Kraken (export_kraken.py: split treino/validação)
 7. Treinar (train.py / ketos) na GPU
 8. Gravar resultado em training_runs (métricas, nº de linhas, modelo, job_id)
 9. Apagar a pasta temporária inteira (imagens + recortes), mesmo em caso de erro
10. status=done | failed (com mensagem)
```

## Mudanças por arquivo

| Onde | Mudança |
| --- | --- |
| `supabase/migrations/05x_training_jobs.sql` | tabela `training_jobs` (id, document_id, requested_by, status `queued/running/done/failed/cancelled`, worker_id, heartbeat_at, params jsonb, result jsonb, error, timestamps); RLS só para service_role; função `claim_training_job(worker_id)` com `for update skip locked` |
| `app/backend/app/api/training.py` | `_eligible()`: aceitar página com `storage_path` **ou** `source_url` permitido + `sha256`; nova rota `POST /api/training/jobs` (admin) e `GET /api/training/jobs` (estado) |
| `app/backend/app/core/auth.py` | registrar as rotas novas (admin/Vinho) |
| `src/recognition/htr/training/image_source.py` (novo) | `fetch_page_bytes(page)`: Storage se houver, senão `source_url` (mesma lista de hosts de `REMOTE_IMAGE_HOSTS`), timeout, limite de 200 MB, verificação de sha256 |
| `src/recognition/htr/training/export_supabase.py` | trocar o download direto do Storage por `fetch_page_bytes`; escrever em pasta temporária recebida por parâmetro |
| `scripts/training_worker.py` (novo) | loop: `claim` → export → `export_kraken` → `train` → registrar → limpar; heartbeat a cada 30 s; Ctrl+C devolve o job para `queued` |
| `scripts/start-training-worker.cmd` (novo) | sobe o worker com `.venv\Scripts\python.exe` (ambiente de `requirements-ml.txt`) |
| `app/frontend/src/pages/TrainingPage.tsx` | botão "Enfileirar treino", lista de jobs com estado, linhas usadas, páginas puladas e erro |
| `tests/` | elegibilidade com `source_url`; sha256 divergente pula a página; pasta temporária apagada após erro; claim concorrente não pega o mesmo job |

## Regras

- **Nada persiste no disco** além da duração do job: `tempfile.TemporaryDirectory()`
  com `try/finally`; o modelo treinado é o único artefato mantido.
- **Integridade**: imagem cujo sha256 não confere não entra no treino (a página
  mudou na fonte); fica listada em `result.skipped_pages`.
- **Gentileza com o DigitArq**: downloads em série ou no máximo 2 em paralelo,
  pausa curta entre páginas, retry com espera em 429/5xx.
- **Só linhas validadas por humanos**: manter os critérios atuais
  (`is_verified`, transcrição humana, quórum de geometria, texto não vazio).
- **Reprodutibilidade**: `training_runs` guarda ids das linhas, sha256 das
  páginas e parâmetros — dá para refazer o mesmo dataset depois.
- O mesmo `image_source.py` serve ao **worker de segmentação Kraken** (próximo
  passo do roteiro), que já baixa a imagem remota e descarta.

## Ordem de implementação

1. Migração `training_jobs` + `claim_training_job`.
2. `image_source.py` + testes (sha256, hosts permitidos, limite de tamanho).
3. Ajustar `_eligible()` e `export_supabase.py`; testar export de 1 livro real.
4. `training_worker.py` + script de início; testar job ponta a ponta com poucas épocas.
5. Rotas da API e tela de treino.
6. Atualizar `docs/vercel.md` (o worker roda fora da Vercel).

## Fora deste plano

- Guardar imagens no Supabase Storage (descartado: custo e redistribuição).
- Treino distribuído entre voluntários.
- Expiração automática da cache de imagens no navegador (ajuste separado).
