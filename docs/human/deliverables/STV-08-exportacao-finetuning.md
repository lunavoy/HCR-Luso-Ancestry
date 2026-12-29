# STV-08 — Exportação de pares para fine-tuning

## Objetivo e aceite

Preparar pares imagem/texto apenas de linhas humanas validadas e de um único livro reservado, mostrando quantidade de linhas e páginas antes de iniciar o ciclo.

## Reserva e prévia

A página Treino HTR permite reservar um livro por oito horas, apresenta linhas/páginas elegíveis e permite libertar a reserva. Apenas uma reserva ativa pode existir. Qualquer usuário autenticado pode reservar, consultar e libertar a própria reserva; administrador pode libertar reserva alheia. A elegibilidade exige transcrição humana corrente validada, texto, polígono utilizável e imagem no Storage.

Desde 03/12/2026 a prévia, as estatísticas e o exportador usam a mesma regra (`core/training_sources.is_training_eligible`): **texto integral e geometria com peso 10** na versão vigente (antes a geometria pedia três pessoas), polígono e imagem utilizáveis. Decisões geométricas antigas, sem nível, valem 2 e pedem reconferência. A prévia devolve `pending` (quantas linhas ficam de fora e porquê: texto, contorno, geometria abaixo de 10, imagem) e `rule`, mostrados em Treino HTR.

## Exportação e conjunto

`export_supabase` consulta a view `v_training_lines`, filtra para o documento reservado e guarda os IDs das linhas em `training-source.json`. `prepare_dataset` só usa esses IDs e produz divisão treino/validação/teste por página quando há páginas suficientes, evitando vazamento entre páginas. O manifesto inclui documento, reserva, páginas, contagens, seed, SHA-256, a regra aplicada e a versão exportada de cada linha (`transcription_id` e assinatura da geometria).

## Migração e verificação

Requer `038_stv_line_review.sql` (a `059_weighted_stage_review.sql` torna a view `v_training_lines` ponderada e acrescenta `transcription_id`) e credenciais Supabase de serviço para a exportação. O agente aplica automaticamente as migrations necessárias e verifica via API, conforme `AGENTS.md`. Conferir a prévia, executar exportação/preparação e verificar que nenhum livro ou linha fora da reserva aparece nos CSVs.
