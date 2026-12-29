# STV-07 — Predição assistida

## Objetivo e aceite

Exibir a predição do modelo por linha e guardar a decisão humana de aceitar, editar ou rejeitar.

## Comportamento

O editor e a revisão mostram o texto predito junto ao campo de transcrição. Ao confirmar sem alterações, regista `accepted`; se o texto difere, `edited`; a ação explícita de rejeitar regista `rejected` e não valida a linha. A pessoa pode continuar editando o texto independentemente da predição.

## Dados

`line_transcriptions.prediction_action` admite `accepted`, `edited`, `rejected`. `ai_text`, modelo e confiança preservam a proveniência da predição; o texto humano é uma versão separada. O constraint da migration impede decisões fora do vocabulário.

## Acesso e verificação

Qualquer usuário autenticado pode tomar as três decisões. Requer `038_stv_line_review.sql`. Cobrir os três casos e verificar texto, ação e proveniência depois de recarregar. A rejeição nunca entra no conjunto de treino.
