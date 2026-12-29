> **Fora do escopo v1.0 (decisão de 02/12/2026):** o fine-tuning ainda não é aplicado por falta de linhas validadas e de usuários. A fila de treino (`ai_jobs`, Treino HTR) fica pronta; o ciclo volta numa próxima etapa, depois da linha de base de CER/WER.

# STV-09 — Ciclo de melhoria

## Objetivo e aceite

Após cada ciclo, manter versão do modelo, identificação do conjunto usado e métricas do conjunto de teste.

## Comportamento implementado

O treino exige manifesto de conjunto reservado e arquivos treino/validação/teste. Antes de iniciar, regista um ciclo `running`; ao concluir, avalia no conjunto de teste e regista CER, WER e correspondência exata. Sucesso e falha ficam gravados, com horários e parâmetros. O manifesto do ciclo mantém hash do dataset e versão/modelo base.

## Dados

`training_runs` guarda reserva/documento, versão, hash SHA-256, contagens de cada split, páginas, parâmetros, estado, métricas, timestamps e erro resumido.

## Acesso, dependências e verificação

Qualquer colaborador autenticado pode consultar prévias/histórico; não há gate de nível para transcrever ou confirmar. O treino requer a migration `038_stv_line_review.sql`, dependências HTR e chave de serviço configurada. Verificar uma execução de sucesso e uma falha simulada; cada uma deve resultar em estado e métricas/erro coerentes.
