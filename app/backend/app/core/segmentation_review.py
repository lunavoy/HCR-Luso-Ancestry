"""Geometry reviews are independent from transcription and documentary labels.

Append-only events reuse workspace_changes (025), including the authenticated
actor. No migration or fabricated is_verified flag is needed for this workflow.

Validação por peso (docs/human/product/etapas-e-niveis-de-contribuicao.md): a geometria de
um item fica validada quando contas distintas somam peso >= 10 sobre a mesma
assinatura (o mesmo contorno). Vale a última decisão de cada conta. Decisões
antigas, gravadas sem nível nem peso, valem como Videira (2): três delas somam
6 e o item volta a pedir reconferência. Classificação e associação têm
julgamentos próprios (evento `label`), separados da geometria.
"""
import hashlib
import json
from collections import defaultdict

from . import contribution_rules as rules

STAGES = ("regions", "lines", "words")
TABLES = {"regions": "regions", "lines": "lines", "words": "words"}
# Limiar ponderado (antes: três pessoas distintas).
THRESHOLD = rules.THRESHOLD
QUORUM = THRESHOLD  # compatibilidade de importação; o valor agora é peso


def geometry(row, stage):
    def points(value):
        if isinstance(value, dict):
            value = value.get("points", [])
        return [[round(float(x), 6), round(float(y), 6)] for x, y in (value or [])]
    return {"polygon": points(row.get("polygon")),
            "baseline": points(row.get("baseline")) if stage == "lines" else [],
            "parent_id": row.get("parent_id") or row.get("region_id") or row.get("line_id")}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def signature(row, stage):
    return digest(geometry(row, stage))


def events_for_pages(client, page_ids, user_id=None):
    return rules.events_for_pages(client, list(page_ids), "segmentation", user_id)


def decisions(events):
    latest = {}
    for event in events:
        if event.get("event") == "decision":
            latest[(event["actor"], event["stage"], event["id"])] = event
    return latest


def adjusted_signatures(events):
    return {(e["stage"], e["id"], signature(e["geometry_after"], e["stage"]))
            for e in events if e.get("event") == "geometry" and e.get("action") == "adjust" and e.get("geometry_after")}


def consensus_votes(items, events):
    """(etapa, item) → {conta: peso} das confirmações vigentes no contorno atual."""
    votes = defaultdict(dict)
    current = {(item["stage"], item["id"]): item["signature"] for item in items}
    for (actor, stage, item_id), event in decisions(events).items():
        if event.get("status") == "confirmed" and event.get("signature") == current.get((stage, item_id)):
            votes[(stage, item_id)][actor] = rules.event_weight(event)
    return votes


def consensus_counts(items, events):
    return {key: len(actors) for key, actors in consensus_votes(items, events).items()}


def consensus_weights(items, events):
    return {key: sum(actors.values()) for key, actors in consensus_votes(items, events).items()}


def label_votes(events):
    """(área, tipo de julgamento) → {valor: {conta: peso}} — classificação e associação."""
    latest = rules.latest_by((e for e in events if e.get("event") == "label"),
                             lambda e: (e["actor"], e.get("id"), e.get("label_kind")))
    result = defaultdict(lambda: defaultdict(dict))
    for (actor, region_id, kind), event in latest.items():
        if event.get("status", "confirmed") == "confirmed":
            result[(region_id, kind)][json.dumps(event.get("value"), sort_keys=True)][actor] = rules.event_weight(event)
    return result


def record_checks(events):
    """área → {"record": peso, "not_record": peso}: «é ou não é registro paroquial».

    Vale a última decisão de cada conta sobre a área; uma decisão sem esse
    julgamento (por exemplo, só o contorno) retira a indicação anterior.
    """
    result = defaultdict(lambda: {"record": 0, "not_record": 0})
    for (actor, stage, item_id), event in decisions(events).items():
        if stage == "regions" and event.get("record_check") in ("record", "not_record"):
            result[item_id][event["record_check"]] += rules.event_weight(event)
    return result


def enrich_training_lines(client, rows):
    """Fail closed: old is_verified flags never substitute weighted geometry votes."""
    if not rows:
        return []
    raw = []
    ids = [r["id"] for r in rows]
    for start in range(0, len(ids), 100):
        raw.extend(client.table("lines").select("id,polygon,baseline,region_id").in_("id", ids[start:start + 100]).execute().data or [])
    items = [{"id": r["id"], "stage": "lines", "signature": signature(r, "lines")} for r in raw]
    events = events_for_pages(client, sorted({r["page_id"] for r in rows}))
    votes = consensus_votes(items, events)
    return [{**row, "geometry_confirmations": len(votes.get(("lines", row["id"]), {})),
             "geometry_weight": sum(votes.get(("lines", row["id"]), {}).values())} for row in rows]
