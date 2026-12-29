# STV-05 — Validação de linha (por peso)

**Revisão:** 03/12/2026 · **Estado:** implementado, sem uso real (057 aplicada; 059 por aplicar).

## Regra

Uma linha só fica validada (pronta para o fine-tuning) quando pessoas
**diferentes** somam **peso 10** confirmando a **mesma versão** do texto:

| Nível | Peso do voto |
|---|---|
| Videira | 2 (5 Videiras validam) |
| Cacho | 5 (2 Cachos validam) |
| Vinho / administração | 10 (1 basta) |

Enquanto não chega a 10, a linha continua na fila de conferência de quem ainda
não a confirmou — outras pessoas, um Vinho ou a administração. Quem já
confirmou ou marcou dúvida não a vê de novo.

Linhas validadas não mudam sem nova versão: alterar o texto grava uma versão
nova, não validada, e os votos começam do zero para ela.

Desde 03/12/2026 (etapas, ver [ETP](ETP-01-etapas-e-niveis-de-contribuicao.md)):

- **Um voto ativo por conta:** vale a última decisão de cada conta; trocar a
  confirmação por dúvida retira o voto daquela versão.
- A **Videira** confirma palavra por palavra em Lapidar (cada ocorrência é um alvo
  com peso próprio); a **linha inteira** é confirmada a partir do Cacho (5) e o
  **gabarito** é do Vinho (10).
- A rota geral de anotações recusa à Videira a confirmação da linha inteira (403).

## Implementação

- `app/backend/app/core/line_review.py` — pesos, limiar e permissões.
- `app/backend/app/api/pages.py` — grava `weight` e `user_level` em
  `line_validation_events`; valida com `is_validated`. Rota
  `GET /api/pages/{id}/line-review` (peso por linha e o que a pessoa já fez).
- `ConfirmLines.tsx` — mostra «Validação: X de 10 · seu voto vale N» e tira
  da fila as linhas que a pessoa já confirmou ou marcou com dúvida.
- Testes: `tests/test_stv.py::test_line_validation_needs_weight_ten_from_different_people`.

- `app/backend/app/api/lapidar.py` — `POST /api/lapidar/lines/{id}/line`
  (linha inteira, dúvida, gabarito) e `/word` (palavra).
- Testes: `tests/test_contribution_stages.py` (9, 10 e 11 pontos; dois Cachos;
  gabarito; dúvida retira o voto).

## Verificação

A migração 057 está aplicada (todos os votos têm peso). Aplicar
`supabase/migrations/059_weighted_stage_review.sql` para que o gatilho da base e
a vista de treino usem a mesma soma ponderada e guardem cada mudança de decisão.
