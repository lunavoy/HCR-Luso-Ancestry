"""Curadoria do treino: pontos de cada área, linha e palavra (administração).

Mostra quanto peso cada alvo já reuniu, com a mesma regra das etapas
(docs/human/product/etapas-e-niveis-de-contribuicao.md): validado com soma >= 10, vale a
última decisão de cada conta, votos antigos sem peso valem 2.

- Área: peso do contorno (Segmentar) e da função atual (classificação).
- Linha: peso do contorno e do texto integral na versão corrente. É a unidade
  que entra no treino da IA, pela regra de `training_sources`.
- Palavra: peso do contorno e da leitura daquela ocorrência (Lapidar).

A administração pode aprovar um alvo («conferido, pronto para o treino») ou
devolvê-lo («precisa de mais consideração»). A decisão vale para a versão
vista: se o contorno ou o texto mudar, ela caduca. Uma linha devolvida fica
fora do treino até ser revista. Os eventos são só de inserção
(`workspace_changes`, kind `curation`).
"""
from __future__ import annotations

import json
from collections import defaultdict

from . import contribution_rules as rules
from . import line_review, reading
from .segmentation_review import consensus_weights, digest, geometry, label_votes, record_checks, signature
from .training_sources import EXCLUSION_LABELS, exclusion_reason

KIND = "curation"
TARGETS = ("regions", "lines", "words")
NEAR = 5  # «perto»: já tem ao menos metade do peso nas duas medidas
DECISIONS = ("approved", "returned", "clear")

REGION_COLUMNS = "id,capture_id,parent_id,polygon,reading_order,region_type,record_id,source_xml_id"
LINE_COLUMNS = "id,region_id,polygon,baseline,reading_order,is_verified"
WORD_COLUMNS = "id,line_id,polygon,seq,text"
VERSION_COLUMNS = "id,line_id,text,source,is_current,is_verified,created_at"


def version_key(target: str, row: dict, *, text: str | None = None, transcription_id: str | None = None) -> str:
    """O que a decisão aprova: contorno (+ versão do texto, na linha; + leitura, na palavra)."""
    shape = signature(row, target)
    if target == "lines":
        return digest([shape, transcription_id])
    if target == "words":
        return digest([shape, text])
    return shape


def latest_decisions(events: list[dict]) -> dict[tuple[str, str], dict]:
    return rules.latest_by((e for e in events if e.get("event") == "decision"), lambda e: (e.get("target"), e.get("id")))


def decision_state(event: dict | None, key: str) -> dict | None:
    """Decisão vigente para a versão atual; uma decisão antiga ou «limpar» não vale."""
    if not event or event.get("version") != key or event.get("decision") not in ("approved", "returned"):
        return None
    return {"decision": event["decision"], "note": event.get("note"), "at": event.get("at")}


def _points(row: dict, stage: str) -> list[dict]:
    return [{"x": x, "y": y} for x, y in geometry(row, stage)["polygon"]]


def _status(ready: bool, near: bool, curation: dict | None) -> str:
    if curation and curation["decision"] == "returned":
        return "returned"
    return "ready" if ready else "near" if near else "below"


def collect(pages_api, lapidar_api, images: list[dict]) -> dict[str, dict]:
    """página → {"regions": [...], "lines": [...], "words": [...]} com pesos e curadoria.

    `pages_api`/`lapidar_api` são os módulos da API (cliente e leitura em lote),
    recebidos por parâmetro para os testes trocarem o acesso ao banco.
    """
    client = pages_api._client()
    ids = [i["id"] for i in images]
    image_by_id = {i["id"]: i for i in images}
    gather = pages_api._gather

    def structure():
        # Capturas → áreas → linhas são dependentes; palavras, transcrições e
        # validações só precisam das linhas e vêm juntas.
        captures = pages_api._select_in("face_captures", "image_id", ids, "id,image_id", paginate=True)
        page_of_capture = {c["id"]: c["image_id"] for c in captures}
        regions = [r for r in pages_api._select_in("regions", "capture_id", list(page_of_capture), REGION_COLUMNS, paginate=True)
                   if r.get("source_xml_id") != pages_api.ORPHAN_REGION_MARKER]
        lines = pages_api._select_in("lines", "region_id", [r["id"] for r in regions], LINE_COLUMNS, paginate=True)
        line_ids = [l["id"] for l in lines]
        words, versions, validation = gather(
            lambda: pages_api._select_in("words", "line_id", line_ids, WORD_COLUMNS, paginate=True),
            lambda: pages_api._select_in("line_transcriptions", "line_id", line_ids, VERSION_COLUMNS, paginate=True),
            lambda: lapidar_api._validation_rows(line_ids),
        )
        return page_of_capture, regions, lines, words, versions, validation

    # Os eventos dependem só das páginas: são lidos enquanto a estrutura chega.
    (page_of_capture, regions, lines, words, versions, validation), segmentation, readings, decisions = gather(
        structure,
        lambda: rules.events_for_pages(client, ids, "segmentation"),
        lambda: rules.events_for_pages(client, ids, "reading"),
        lambda: rules.events_for_pages(client, ids, KIND),
    )
    curated = latest_decisions(decisions)
    page_of_region = {r["id"]: page_of_capture.get(r["capture_id"]) for r in regions}
    current: dict[str, dict] = {}
    for version in sorted(versions, key=lambda v: str(v.get("created_at") or "")):
        if version.get("is_current"):
            current[version["line_id"]] = version

    items = ([{"id": r["id"], "stage": "regions", "signature": signature(r, "regions")} for r in regions]
             + [{"id": l["id"], "stage": "lines", "signature": signature(l, "lines")} for l in lines]
             + [{"id": w["id"], "stage": "words", "signature": signature(w, "words")} for w in words])
    shape_weight = consensus_weights(items, segmentation)
    labels = label_votes(segmentation)
    checks = record_checks(segmentation)
    validation_by_line: dict[str, list[dict]] = defaultdict(list)
    for row in validation:
        validation_by_line[row["line_id"]].append(row)
    words_by_line: dict[str, list[dict]] = defaultdict(list)
    for word in words:
        words_by_line[word["line_id"]].append(word)

    result = {pid: {"regions": [], "lines": [], "words": []} for pid in ids}
    for region in regions:
        pid = page_of_region.get(region["id"])
        if pid not in result:
            continue
        kind = region.get("region_type") or None
        voters = labels.get((region["id"], "classification"), {}).get(json.dumps(kind, sort_keys=True), {}) if kind else {}
        geometry_weight = shape_weight.get(("regions", region["id"]), 0)
        classification_weight = sum(voters.values())
        curation = decision_state(curated.get(("regions", region["id"])), version_key("regions", region))
        ready = geometry_weight >= rules.THRESHOLD and classification_weight >= rules.THRESHOLD
        near = geometry_weight >= NEAR and classification_weight >= NEAR
        check = checks.get(region["id"])
        result[pid]["regions"].append({
            "id": region["id"], "reading_order": region.get("reading_order") or 0, "polygon": _points(region, "regions"),
            "region_type": kind, "record_id": region.get("record_id"),
            "geometry_weight": geometry_weight, "classification_weight": classification_weight,
            "record_check": dict(check) if check else None,
            "status": _status(ready, near, curation), "curation": curation,
            "version": version_key("regions", region)})

    region_page = {r["id"]: page_of_region.get(r["id"]) for r in regions}
    for line in lines:
        pid = region_page.get(line["region_id"])
        if pid not in result:
            continue
        version = current.get(line["id"])
        text = (version or {}).get("text") or ""
        line_events = [e for e in readings if e.get("line_id") == line["id"]]
        votes = line_review.line_votes(validation_by_line[line["id"]], line_events)
        text_weight = sum(votes.get((version or {}).get("id"), {}).values())
        geometry_weight = shape_weight.get(("lines", line["id"]), 0)
        key = version_key("lines", line, transcription_id=(version or {}).get("id"))
        curation = decision_state(curated.get(("lines", line["id"])), key)
        image = image_by_id.get(pid) or {}
        # Mesma regra do exportador (v_training_lines da migração 059 + training_sources):
        # linha e versão verificadas e texto integral com peso 10 na versão corrente.
        row = {"is_verified": bool(line.get("is_verified")) and bool((version or {}).get("is_verified"))
                              and text_weight >= rules.THRESHOLD,
               "transcription_source": (version or {}).get("source"), "corrected_text": text,
               "polygon": geometry(line, "lines")["polygon"], "geometry_weight": geometry_weight,
               "storage_bucket": image.get("storage_bucket"), "storage_path": image.get("storage_path"),
               "source_url": image.get("source_url"), "sha256": image.get("sha256")}
        reason = exclusion_reason(row)
        if curation and curation["decision"] == "returned":
            reason = "returned"
        text_validated = row["is_verified"]
        near = geometry_weight >= NEAR and text_weight >= NEAR
        result[pid]["lines"].append({
            "id": line["id"], "region_id": line["region_id"], "reading_order": line.get("reading_order") or 0,
            "polygon": _points(line, "lines"), "text": text, "transcription_id": (version or {}).get("id"),
            "source": (version or {}).get("source"),
            "geometry_weight": geometry_weight, "text_weight": text_weight, "text_validated": text_validated,
            "ready": reason is None, "reason": reason, "reason_label": EXCLUSION_LABELS.get(reason) if reason else None,
            "status": _status(reason is None, near, curation), "curation": curation, "version": key})

        ordered = sorted(words_by_line.get(line["id"], []), key=lambda w: w.get("seq") or 0)
        found = reading.tokens(text)
        aligned = bool(ordered) and len(ordered) == len(found)
        wvotes = reading.word_votes(line_events, line["id"])
        for index, word in enumerate(ordered):
            token = found[index]["text"] if aligned else (word.get("text") or "")
            reading_weight = reading.word_weight(wvotes.get(reading.target(index), {}), token) if aligned else 0
            word_shape = shape_weight.get(("words", word["id"]), 0)
            key = version_key("words", word, text=token)
            curation = decision_state(curated.get(("words", word["id"])), key)
            ready = word_shape >= rules.THRESHOLD and reading_weight >= rules.THRESHOLD
            near = word_shape >= NEAR and reading_weight >= NEAR
            result[pid]["words"].append({
                "id": word["id"], "line_id": line["id"], "index": index, "polygon": _points(word, "words"),
                "text": token, "aligned": aligned,
                "geometry_weight": word_shape, "reading_weight": reading_weight,
                "status": _status(ready, near, curation), "curation": curation, "version": key})
    for value in result.values():
        value["regions"].sort(key=lambda r: r["reading_order"])
        value["lines"].sort(key=lambda l: (l["region_id"], l["reading_order"]))
    return result


def counts(items: list[dict]) -> dict[str, int]:
    out = {"total": len(items), "ready": 0, "near": 0, "below": 0, "returned": 0, "approved": 0}
    for item in items:
        out[item["status"]] += 1
        if item["curation"] and item["curation"]["decision"] == "approved":
            out["approved"] += 1
    return out


def returned_lines(client, rows: list[dict]) -> set[str]:
    """Linhas devolvidas pela administração na versão corrente (fora do treino).

    `rows` precisam de `id`, `page_id`, `polygon`, `baseline`, `region_id` e
    `transcription_id`; os que faltarem são lidos do banco.
    """
    if not rows:
        return set()
    curated = latest_decisions(rules.events_for_pages(client, sorted({str(r["page_id"]) for r in rows if r.get("page_id")}), KIND))
    pending = [r["id"] for r in rows if (curated.get(("lines", r["id"])) or {}).get("decision") == "returned"]
    if not pending:
        return set()
    shapes, versions = {}, {}
    for start in range(0, len(pending), 200):
        chunk = pending[start:start + 200]
        for row in client.table("lines").select("id,polygon,baseline,region_id").in_("id", chunk).execute().data or []:
            shapes[row["id"]] = row
        for row in client.table("line_transcriptions").select("id,line_id,is_current").in_("line_id", chunk).execute().data or []:
            if row.get("is_current"):
                versions[row["line_id"]] = row["id"]
    return {line_id for line_id in pending if line_id in shapes and decision_state(
        curated.get(("lines", line_id)), version_key("lines", shapes[line_id], transcription_id=versions.get(line_id)))}

