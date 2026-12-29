# STV-06 — Linha com dúvida

**Revisão:** 03/12/2026 · **Estado:** implementado, sem uso real.

Marcar **«Tenho dúvida»** nunca valida a linha. A dúvida fica registada
(`ambiguity_marked`) e a linha segue para outras pessoas. Quem marcou a dúvida
não conta para validá-la: as outras pessoas precisam somar peso 10 (STV-05).

Desde 03/12/2026 vale a **última decisão de cada conta**: quem confirmou e depois
marcou dúvida deixa de somar; quem volta a confirmar soma de novo. Pular uma
palavra ou uma linha não soma peso e não penaliza. Uma linha ilegível continua
pendente para o coletivo; o Vinho pode manter a dúvida e preservar as
alternativas («Sugerir leitura»).

A Videira corrige uma palavra de cada vez em Lapidar; a linha inteira fica com o
Cacho e o Vinho (PER-04).

Ficheiros: `core/line_review.py` (`line_votes`, `doubters`), `api/lapidar.py`,
`api/pages.py`, `LapidarPage.tsx`, `ConfirmLines.tsx`.
