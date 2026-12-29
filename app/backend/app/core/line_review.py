"""Revisão de linha por peso (STV-05/06).

Regras (docs/human/product/etapas-e-niveis-de-contribuicao.md, Lapidar):
- Peso de cada decisão: Videira 2, Cacho 5, Vinho 10, administração 10.
- Uma versão integral da linha fica validada quando contas diferentes somam
  10 sobre ela. Vale a última decisão de cada conta: trocar a confirmação por
  dúvida retira o voto; repetir a confirmação não soma duas vezes.
- A Videira trabalha por palavra (correção pontual, peso 2 na leitura daquela
  ocorrência). Editar e dar o veredito sobre a linha inteira é do Cacho para
  cima.
- Votos legados de linha (antes desta regra) conservam a sua procedência e o
  peso gravado; sem peso gravado valem como Videira.
- Pesos, limiar e confiança da IA são informação da administração.
"""
from __future__ import annotations

from fastapi import HTTPException

from . import contribution_rules as rules

WEIGHTS = rules.WEIGHTS
THRESHOLD = rules.THRESHOLD
LEGACY_WEIGHT = rules.LEGACY_WEIGHT
level_of = rules.level_of
weight_of = rules.weight_of


def can_edit_text(user) -> bool:
    """Substituir o texto integral da linha (Cacho, Vinho e administração)."""
    return rules.can(user, "lapidar.line")


def can_confirm_line(user) -> bool:
    return rules.can(user, "lapidar.line")


def can_fix_gabarito(user) -> bool:
    return rules.can(user, "lapidar.gabarito")


def needs_justification(user) -> bool:
    return False


def check_text_change(user, justification: str | None) -> str | None:
    """Erro HTTP quando a pessoa não pode alterar o texto; devolve a justificativa limpa."""
    if not can_edit_text(user):
        raise HTTPException(403, "Na Videira a correção é feita palavra por palavra, na aba Lapidar.")
    reason = " ".join((justification or "").split())
    return reason[:500] or None


def weight_reached(votes: dict[str, int], doubters: set[str] | frozenset = frozenset()) -> int:
    """Soma dos pesos por pessoa distinta; quem marcou dúvida não conta."""
    return sum(weight for user_id, weight in votes.items() if user_id not in doubters)


def is_validated(votes: dict[str, int], doubters: set[str] | frozenset = frozenset()) -> bool:
    return weight_reached(votes, doubters) >= THRESHOLD


def line_votes(validation_rows: list[dict], reading_events: list[dict] = ()) -> dict[str, dict[str, int]]:
    """versão (transcription_id) → {conta: peso}, com a última decisão de cada conta.

    `validation_rows`: line_validation_events (confirmed / ambiguity_marked).
    `reading_events`: eventos `reading` de linha gravados em workspace_changes,
    que registram reconfirmações e dúvidas posteriores (a tabela de votos aceita
    uma linha por versão, conta e decisão).
    """
    timeline: list[tuple[str, int, str, dict]] = []
    for row in validation_rows:
        if not row.get("user_id"):
            continue
        stamp = str(row.get("created_at") or "")
        timeline.append((stamp, 0, f"v{row.get('id') or 0:>012}", {
            "line_id": row.get("line_id"), "actor": row["user_id"], "version": row.get("transcription_id"),
            "decision": "confirmed" if row.get("decision") == "confirmed" else "doubt",
            "weight": rules.event_weight(row)}))
    for event in reading_events:
        if event.get("event") != "line" or not event.get("actor"):
            continue
        timeline.append((str(event.get("at") or ""), 1, f"r{event.get('order') or 0:>012}", {
            "line_id": event.get("line_id"), "actor": event["actor"], "version": event.get("transcription_id"),
            "decision": "confirmed" if event.get("decision") == "confirmed" else "doubt",
            "weight": rules.event_weight(event)}))
    timeline.sort(key=lambda item: (item[0], item[1], item[2]))
    latest = rules.latest_by((item[3] for item in timeline), lambda e: (e["actor"], e["line_id"]))
    votes: dict[str, dict[str, int]] = {}
    for (actor, _line), event in latest.items():
        if event["decision"] == "confirmed" and event.get("version"):
            bucket = votes.setdefault(event["version"], {})
            bucket[actor] = max(bucket.get(actor, 0), event["weight"])
    return votes


def doubters(validation_rows: list[dict], reading_events: list[dict] = ()) -> dict[str, set[str]]:
    """linha → contas cuja última decisão sobre a linha é dúvida."""
    timeline = []
    for row in validation_rows:
        if row.get("user_id"):
            timeline.append((str(row.get("created_at") or ""), 0, row.get("id") or 0, row["user_id"], row.get("line_id"),
                             "confirmed" if row.get("decision") == "confirmed" else "doubt"))
    for event in reading_events:
        if event.get("event") == "line" and event.get("actor"):
            timeline.append((str(event.get("at") or ""), 1, event.get("order") or 0, event["actor"], event.get("line_id"),
                             "confirmed" if event.get("decision") == "confirmed" else "doubt"))
    timeline.sort(key=lambda item: item[:3])
    latest = {}
    for *_, actor, line_id, decision in timeline:
        latest[(actor, line_id)] = decision
    result: dict[str, set[str]] = {}
    for (actor, line_id), decision in latest.items():
        if decision == "doubt":
            result.setdefault(line_id, set()).add(actor)
    return result
