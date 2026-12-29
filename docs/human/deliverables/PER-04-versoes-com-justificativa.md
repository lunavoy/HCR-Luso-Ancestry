# PER-04 — Alteração de texto com justificativa

**Revisão:** 03/12/2026 · **Estado:** implementado, sem uso real (migração 057 aplicada).

| Nível | Pode alterar o texto? | Justificativa | Para validar a nova versão |
|---|---|---|---|
| Videira | Só uma palavra de cada vez, em Lapidar (a linha inteira, não) | — | cada palavra: 5 Videiras, ou peso 10 somado |
| Cacho | Sim | Obrigatória | a própria (5) + outro Cacho, ou um Vinho |
| Vinho | Sim | Obrigatória | a própria (10): já fica validada |
| Administração | Sim, livremente | Opcional | a própria (10) |

A justificativa é escolhida numa lista («Corrigi a leitura da IA», «Letra
mal lida», «Abreviatura desdobrada», «Grafia original mantida») ou escrita.
Fica em `line_transcriptions.justification`, com `author_level`. A versão
anterior continua na base (`is_current = false`).

Servidor: `core/line_review.check_text_change` (403 para Videira, 422 sem
motivo), aplicado em `POST /api/lapidar/lines/{id}/line` e na rota geral de
anotações. Interface: painel «Linha inteira» em Lapidar (e «Por que você alterou
o texto?» em `ConfirmLines`). A correção pontual da Videira também grava uma
versão nova da linha, com a palavra trocada só naquela ocorrência.
Testes: `tests/test_stv.py::test_whole_line_text_is_cacho_up_and_cacho_up_must_justify`,
`tests/test_contribution_stages.py`.
