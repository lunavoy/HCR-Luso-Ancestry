# PER-05 — Taxa de acerto (substitui a consulta de versões)

**Revisão:** 02/12/2026 · **Estado:** implementado. A tela de versões por linha
foi retirada do escopo por decisão de projeto.

Quando um Vinho ou a administração valida uma linha, essa versão vira a
referência. O app compara com ela, caractere a caractere (1 − distância de
Levenshtein normalizada), tudo o que Videiras e Cachos fizeram na linha:
versões que escreveram e versões que confirmaram. A média é a **taxa de acerto**.

- A partir de 5 linhas comparadas: ≥ 90% ganha o selo **«Leitor preciso»** e
  um aviso de parabéns; < 70% recebe um aviso para ler com mais atenção.
- Colaborador: cartão «Taxa de acerto» em Próxima contribuição.
- Administração: tabela por pessoa em Estatísticas.

Ficheiros: `app/backend/app/api/accuracy.py` (`GET /api/accuracy/me`,
`GET /api/accuracy`), `components/contributions/AccuracyCard.tsx`.
Teste: `tests/test_stv.py::test_accuracy_compares_learners_with_vinho_reference`.
