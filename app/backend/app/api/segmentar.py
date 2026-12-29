"""Segmentar: classificação, associação e composição como operações próprias.

docs/human/product/etapas-e-niveis-de-contribuicao.md, Parte I §1 e Parte II:
- Detectar um contorno (geometria), atribuir seu tipo (classificação),
  associá-lo a um registro (associação) e validar a composição são quatro
  operações distintas, com julgamentos e pesos separados.
- Videira desenha; Cacho classifica e associa; Vinho resolve composição,
  continuidade e perícia. A administração faz tudo.
- `parent_id` descreve o encaixe físico e nunca decide o pertencimento:
  a associação é sempre uma escolha explícita de `record_id`.

Cada ato grava um evento `segmentation/label` em workspace_changes com autor,
nível e peso no momento do ato. A geometria continua em api/segmentation.py.
"""
from __future__ import annotations

import json
import logging
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from . import pages
from ..core import contribution_rules as rules
from ..core.auth import current_user
from ..core.collection_naming import canonical_book_type
from ..core.document_semantics import (BOOK_COMPONENTS, BOOK_UNITS, PAGE_COMPONENTS, RECORD_TYPE_ALIASES,
                                       composition_issues)
from ..core.pericia import LEGACY_PHYSICAL_REGION_TYPES
from ..core.segmentation_review import events_for_pages, label_votes, record_checks

router = APIRouter(prefix="/api/segmentar", tags=["segmentar"])
logger = logging.getLogger(__name__)

RECORD_TYPES = {"baptism", "marriage", "death", "opening_term", "closing_term", "book_index", "other"}
# O tipo do registro paroquial vem do livro (metadados), nunca de uma escolha no painel.
BOOK_TO_RECORD_TYPE = {"batismo": "baptism", "casamento": "marriage", "obito": "death"}
REGION_COLUMNS = "id,capture_id,region_type,record_id,continues_region_id,parent_id,reading_order,polygon,source_xml_id"


def _lock(page_id: str):
    with pages._segment_lock:
        if page_id in pages._saving_annotations or page_id in pages._segmenting:
            raise HTTPException(409, "Aguarde o salvamento da página antes de classificar.")
        pages._saving_annotations.add(page_id)


def _unlock(page_id: str):
    with pages._segment_lock:
        pages._saving_annotations.discard(page_id)


def _region(region_id: str) -> dict:
    rows = pages._client().table("regions").select(REGION_COLUMNS).eq("id", region_id).limit(1).execute().data or []
    if not rows or rows[0].get("source_xml_id") == pages.ORPHAN_REGION_MARKER:
        raise HTTPException(404, "Área não encontrada.")
    return rows[0]


def _region_page_id(region: dict) -> str:
    captures = pages._client().table("face_captures").select("image_id").eq("id", region["capture_id"]).limit(1).execute().data or []
    if not captures:
        raise HTTPException(404, "Área sem página.")
    return captures[0]["image_id"]


def _page_regions(page_id: str) -> tuple[dict, dict[str, dict]]:
    """A página e todas as suas áreas (de todas as capturas), lidas de uma vez."""
    client = pages._client()
    image, captures = pages._gather(
        lambda: pages._image(page_id),
        lambda: client.table("face_captures").select("id").eq("image_id", page_id).execute().data or [])
    rows = client.table("regions").select(REGION_COLUMNS).in_(
        "capture_id", [c["id"] for c in captures]).execute().data or [] if captures else []
    return image, {r["id"]: r for r in rows if r.get("source_xml_id") != pages.ORPHAN_REGION_MARKER}


def book_record_type(document_id: str) -> str | None:
    """Tipo dos registros paroquiais do livro: metadados do livro, senão da coleção."""
    client = pages._client()
    rows = client.table("documents").select("metadata,collection_id").eq("id", document_id).limit(1).execute().data or []
    document = rows[0] if rows else {}
    values = [(document.get("metadata") or {}).get("record_type")]
    if document.get("collection_id"):
        found = client.table("collections").select("book_type").eq("id", document["collection_id"]).limit(1).execute().data or []
        values.append((found[0] if found else {}).get("book_type"))
    for value in values:
        value = RECORD_TYPE_ALIASES.get(value or "", value)
        record_type = BOOK_TO_RECORD_TYPE.get(canonical_book_type(value) or "")
        if record_type:
            return record_type
    return None


def _record_pages(record_ids: list[str]) -> dict[str, list[int]]:
    """Páginas (ordem digital) onde cada registro tem alguma parte."""
    if not record_ids:
        return {}
    regions = [r for r in pages._select_in("regions", "record_id", record_ids, "record_id,capture_id,source_xml_id")
               if r.get("source_xml_id") != pages.ORPHAN_REGION_MARKER]
    capture_ids = sorted({r["capture_id"] for r in regions if r.get("capture_id")})
    captures = {c["id"]: c["image_id"] for c in pages._select_in("face_captures", "id", capture_ids, "id,image_id")} if capture_ids else {}
    image_ids = sorted(set(captures.values()))
    orders = {i["id"]: i.get("digital_order") for i in pages._select_in("images", "id", image_ids, "id,digital_order")} if image_ids else {}
    result: dict[str, set[int]] = {}
    for region in regions:
        number = orders.get(captures.get(region.get("capture_id")))
        if number is not None:
            result.setdefault(region["record_id"], set()).add(number)
    return {record_id: sorted(numbers) for record_id, numbers in result.items()}


def _book_records(document_id: str) -> list[dict]:
    rows = pages._select_in("records", "document_id", [document_id],
                            "id,record_type,record_label,is_verified,created_at", paginate=True)
    ids = [r["id"] for r in rows]
    contents, numbers = pages._gather(lambda: pages._record_contents(ids) if ids else {},
                                      lambda: _record_pages(ids))
    return [{"id": r["id"], "record_type": r.get("record_type"), "is_verified": bool(r.get("is_verified")),
             "label": pages._display_label(r.get("record_type"), contents.get(r["id"])) or r.get("record_label"),
             # Páginas em que o registro já tem partes: distingue registros do mesmo tipo na lista.
             "pages": numbers.get(r["id"], [])}
            for r in sorted(rows, key=lambda r: str(r.get("created_at") or ""))]


def _label_state(region: dict, votes, user_id: str, admin: bool) -> dict:
    result = {}
    for kind, value in (("classification", region.get("region_type") or None),
                        ("association", region.get("record_id")),
                        ("continuation", region.get("continues_region_id"))):
        bucket = votes.get((region["id"], kind), {})
        voters = bucket.get(json.dumps(value, sort_keys=True), {})
        weight = sum(voters.values())
        item = {"value": value, "validated": value is not None and weight >= rules.THRESHOLD,
                "mine": user_id in voters,
                # Alguém já decidiu o valor atual (inclusive «não pertence a um registro»).
                "decided": bool(voters)}
        if admin:
            item["weight"] = weight
        result[kind] = item
    return result


@router.get("/pages/{page_id}")
def page_labels(page_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return labels_value(str(page_id), user)


def labels_value(page_id: str, user: User) -> dict:
    client = pages._client()
    image = pages._image(page_id)

    def page_regions():
        capture = pages._ensure_capture(image)
        return [r for r in client.table("regions").select(REGION_COLUMNS).eq("capture_id", capture["id"]).execute().data or []
                if r.get("source_xml_id") != pages.ORPHAN_REGION_MARKER]

    # Leituras independentes em paralelo (antes: ~15 idas e voltas em sequência).
    regions, events, records, record_type = pages._gather(
        page_regions,
        lambda: events_for_pages(client, [image["id"]]),
        lambda: _book_records(image["document_id"]),
        lambda: book_record_type(image["document_id"]))
    votes = label_votes(events)
    checks = record_checks(events)
    admin = rules.level_of(user) == "admin"
    by_id = {r["id"]: r for r in records}
    on_page = sorted({r.get("record_id") for r in regions if r.get("record_id") in by_id}, key=str)
    parts: dict[str, list[dict]] = {}
    for row in pages._select_in("regions", "record_id", on_page, "id,region_type,capture_id,record_id") if on_page else []:
        parts.setdefault(row["record_id"], []).append(row)
    composition = {}
    for record_id in on_page:
        record, components = by_id[record_id], parts.get(record_id, [])
        composition[record_id] = {"verified": record["is_verified"],
                                  "issues": composition_issues(record["record_type"], components),
                                  "components": len(components)}
    return {
        "page": {"id": image["id"], "document_id": image["document_id"], "number": image.get("digital_order")},
        "level": rules.level_of(user),
        "can": {op: rules.can(user, op) for op in ("segment.classify", "segment.associate", "segment.composition")},
        "regions": [{"id": r["id"], "region_type": r.get("region_type") or None, "record_id": r.get("record_id"),
                     "continues_region_id": r.get("continues_region_id"), "parent_id": r.get("parent_id"),
                     "labels": _label_state(r, votes, str(user.id), admin),
                     # Indicação da Videira (e de quem mais decidiu): é ou não é registro paroquial.
                     "record_check": dict(checks[r["id"]]) if r["id"] in checks else None} for r in regions],
        "records": records,
        # Tipo de um novo registro paroquial nesta página: vem dos metadados do livro.
        "book_record_type": record_type,
        "composition": composition,
    }


class LabelIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["classification", "association", "continuation"]
    value: str | None = Field(default=None, max_length=80)
    # Valor que a pessoa viu antes de decidir: o servidor confere antes de gravar.
    expected: str | None = Field(default=None, max_length=80)
    # Ignorado: o tipo do novo registro vem do livro (registro paroquial) ou da
    # função da área (termo de abertura, termo de encerramento, índice).
    new_record_type: str | None = Field(default=None, max_length=40)
    status: Literal["confirmed", "uncertain"] = "confirmed"


def _reopen_composition(record_ids: set[str]) -> None:
    ids = sorted(r for r in record_ids if r)
    if ids:
        pages._client().table("records").update({"is_verified": False, "verified_at": None}).in_("id", ids).execute()


OPERATIONS = {"classification": "segment.classify", "association": "segment.associate",
              "continuation": "segment.composition"}
FIELDS = {"classification": "region_type", "association": "record_id", "continuation": "continues_region_id"}


def _is_new_record(value: str | None) -> bool:
    return bool(value) and (value == "new" or value.startswith("new:"))


class _LabelBatch:
    """Escolhas de função, registro e continuidade de uma página, aplicadas em memória.

    Cada escolha é conferida contra o estado já alterado pelas anteriores (a
    função antes do registro, como na tela). Nada vai ao banco até `commit`,
    que grava tudo de uma vez: registros novos num só insert, as áreas em
    paralelo e os eventos numa só linha de workspace_changes. Antes, cada
    escolha era um pedido com ~20 idas e voltas ao Supabase (7-8 s cada).
    """

    def __init__(self, image: dict, regions: dict[str, dict], user: User):
        self.image, self.user, self.client = image, user, pages._client()
        self.regions = regions
        self.on_page = set(regions)
        self._records: dict[str, dict] | None = None
        self._book_type: str | None = None
        self._book_type_read = False
        self._latest: dict | None = None
        self.new_records: dict[str, str] = {}   # marca do registro novo → tipo
        self.updates: dict[str, dict] = {}      # área → campos alterados
        self.reopened: set[str] = set()
        self.events: list[dict] = []

    def records(self) -> dict[str, dict]:
        if self._records is None:
            self._records = {r["id"]: r for r in pages._select_in(
                "records", "document_id", [self.image["document_id"]], "id,record_type")}
        return self._records

    def book_type(self) -> str | None:
        if not self._book_type_read:
            self._book_type, self._book_type_read = book_record_type(self.image["document_id"]), True
        return self._book_type

    def region(self, region_id: str) -> dict:
        """Área de destino de uma continuidade; pode estar em outra página."""
        if region_id not in self.regions:
            self.regions[region_id] = _region(region_id)
        return self.regions[region_id]

    def continues(self, region_id: str) -> str | None:
        if region_id in self.regions:
            return self.regions[region_id].get("continues_region_id")
        found = self.client.table("regions").select("continues_region_id").eq("id", region_id).limit(1).execute().data or []
        return (found[0] if found else {}).get("continues_region_id")

    @classmethod
    def open(cls, page_id: str, user: User) -> "_LabelBatch":
        """Áreas da página e decisões anteriores desta conta, lidas ao mesmo tempo."""
        (image, regions), events = pages._gather(
            lambda: _page_regions(page_id),
            lambda: events_for_pages(pages._client(), [page_id], str(user.id)))
        batch = cls(image, regions, user)
        batch._latest = batch._index(events)
        return batch

    @staticmethod
    def _index(events: list[dict]) -> dict:
        latest: dict = {}
        for event in events:
            if event.get("event") == "label":
                latest[(event.get("id"), event.get("label_kind"))] = event
        return latest

    def latest(self) -> dict:
        """Última decisão de rótulo desta conta por (área, tipo), para não repetir contribuição."""
        if self._latest is None:
            self._latest = self._index(events_for_pages(self.client, [self.image["id"]], str(self.user.id)))
        return self._latest

    def apply(self, region_id: str, payload: LabelIn) -> str | None:
        rules.require(self.user, OPERATIONS[payload.kind])
        region = self.regions.get(region_id) if region_id in self.on_page else None
        if not region:
            raise HTTPException(404, "Área não encontrada.")
        current = region.get(FIELDS[payload.kind]) or None
        if (payload.expected or None) != current:
            raise HTTPException(409, "Esta área mudou desde a sua leitura. A tela foi atualizada; confira antes de decidir.")
        value = (payload.value or "").strip() or None
        update: dict = {}
        reopened: set[str] = set()
        if payload.kind == "classification":
            if not value:
                raise HTTPException(422, "Escolha a função desta área.")
            if value in LEGACY_PHYSICAL_REGION_TYPES:
                raise HTTPException(422, "Danos, manchas e rasgos são marcados na Perícia, não como área.")
            if value != current:
                update["region_type"] = value
                if region.get("record_id"):
                    reopened.add(region["record_id"])
        elif payload.kind == "association":
            kind = region.get("region_type") or ""
            record_type = None
            if _is_new_record(value):
                if not kind:
                    raise HTTPException(422, "Diga primeiro a função desta área.")
                if kind in PAGE_COMPONENTS | BOOK_COMPONENTS:
                    raise HTTPException(422, "Componentes de página ou de livro ficam sem vínculo a um registro.")
                # Termo de abertura, de encerramento e índice são unidades do próprio
                # livro; as demais partes formam um registro paroquial do tipo do livro.
                record_type = kind if kind in BOOK_UNITS else self.book_type()
                if record_type not in RECORD_TYPES:
                    raise HTTPException(422, "O livro não tem o tipo de registro (batismo, casamento ou óbito) nos metadados. Complete os metadados do livro.")
                # «new» sozinho (pedido de uma escolha só) sempre cria um registro próprio.
                if value == "new":
                    value = f"new:#{len(self.new_records)}"
                record_type = self.new_records.setdefault(value, record_type)
            elif value:
                if value not in self.records():
                    raise HTTPException(422, "O registro precisa pertencer a este livro.")
                record_type = self.records()[value]["record_type"]
            if value:
                if kind in PAGE_COMPONENTS | BOOK_COMPONENTS:
                    raise HTTPException(422, "Componentes de página ou de livro ficam sem vínculo a um registro.")
                if kind in BOOK_UNITS and record_type != kind:
                    raise HTTPException(422, "O componente deve pertencer à unidade documental do mesmo tipo.")
            if value != current and region.get("continues_region_id"):
                raise HTTPException(409, "Desfaça a continuidade desta área antes de mudar o registro.")
            if value != current:
                update["record_id"] = value
                reopened |= {current, value} - {None}
        else:  # continuation
            if value:
                if value == region["id"]:
                    raise HTTPException(422, "Uma área não pode continuar a si mesma.")
                previous = self.region(value)
                if not region.get("record_id") or previous.get("record_id") != region.get("record_id"):
                    raise HTTPException(422, "A continuação precisa pertencer ao mesmo registro e livro.")
                if (previous.get("region_type") or "") != (region.get("region_type") or ""):
                    raise HTTPException(422, "Escolha uma parte do mesmo tipo: texto principal com texto principal, nota com nota.")
                seen, cursor = {region["id"]}, value
                while cursor:
                    if cursor in seen:
                        raise HTTPException(422, "As partes não podem formar um ciclo de continuação.")
                    seen.add(cursor)
                    cursor = self.continues(cursor)
            if value != current:
                update["continues_region_id"] = value
                reopened.add(region.get("record_id"))
        if update:
            region.update(update)
            self.updates.setdefault(region["id"], {}).update(update)
            self.reopened |= reopened
        event = {"kind": "segmentation", "event": "label", "label_kind": payload.kind, "id": region["id"],
                 "value": value, "previous": current, "status": payload.status,
                 "action": "change" if update else "confirm",
                 "level": rules.level_of(self.user), "weight": rules.weight_of(self.user)}
        latest = self.latest().get((region["id"], payload.kind))
        # Repetir a mesma decisão não é uma segunda contribuição.
        if update or not latest or latest.get("value") != value or latest.get("status") != payload.status:
            self.events.append(event)
            self.latest()[(region["id"], payload.kind)] = event
        return value

    def commit(self) -> dict[str, str]:
        """Grava tudo; devolve marca do registro novo → id criado."""
        created: dict[str, str] = {}
        if self.new_records:
            # O id nasce aqui: cada marca aponta para o seu registro sem depender da ordem da resposta.
            created = {token: str(uuid4()) for token in self.new_records}
            rows = self.client.table("records").insert([{
                "id": created[token], "document_id": self.image["document_id"], "record_type": record_type,
                "completeness": "complete", "extraction_status": "manual", "is_verified": False}
                for token, record_type in self.new_records.items()]).execute().data or []
            if len(rows) != len(created):
                raise HTTPException(502, "Não foi possível criar o registro.")

        def resolve(value):
            return created.get(value, value) if isinstance(value, str) else value

        updates = {rid: {key: resolve(value) for key, value in fields.items()} for rid, fields in self.updates.items()}
        # Áreas com a mesma mudança (ex.: várias passam a «Assinatura») vão num
        # só pedido; grupos diferentes vão em paralelo. Cada pedido falha sozinho.
        groups: dict[tuple, list[str]] = {}
        for rid, fields in updates.items():
            groups.setdefault(tuple(sorted(fields.items())), []).append(rid)
        writes = [(dict(key), ids[start:start + 100]) for key, ids in groups.items()
                  for start in range(0, len(ids), 100)]

        def write(item):
            fields, ids = item
            try:
                self.client.table("regions").update(fields).in_("id", ids).execute()
            except Exception:  # noqa: BLE001 — a falha é tratada em conjunto abaixo
                logger.exception("Falha ao gravar as áreas %s", ids)
                return ids
            return []

        failed = {rid for ids in pages._parallel(write, writes) for rid in ids}
        events = [{**event, "value": resolve(event["value"]), "previous": resolve(event["previous"])}
                  for event in self.events if event["id"] not in failed]
        if failed:
            # O que foi gravado fica registrado; registros novos sem nenhuma área são desfeitos.
            used = {fields.get("record_id") for rid, fields in updates.items() if rid not in failed}
            orphans = [rid for rid in created.values() if rid not in used]
            if orphans:
                self.client.table("records").delete().in_("id", orphans).execute()
        # Reabrir a composição e registrar os eventos são gravações independentes.
        pages._gather(
            lambda: _reopen_composition({resolve(r) for r in self.reopened} - set(created.values())),
            lambda: rules.append_events(self.client, self.image["id"], str(self.user.id), events))
        if failed:
            raise HTTPException(502, "Parte das escolhas não foi gravada. Tente de novo.")
        return created


@router.put("/regions/{region_id}/label")
def set_label(region_id: UUID, payload: LabelIn, user: User = Depends(current_user)) -> dict:
    rules.require(user, OPERATIONS[payload.kind])
    pid = _region_page_id(_region(str(region_id)))
    _lock(pid)
    try:
        batch = _LabelBatch.open(pid, user)
        batch.apply(str(region_id), payload)
        batch.commit()
        return labels_value(pid, user)
    finally:
        _unlock(pid)


class PageLabelIn(LabelIn):
    region_id: UUID


class PageLabelsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    labels: list[PageLabelIn] = Field(min_length=1, max_length=2000)


@router.put("/pages/{page_id}/labels")
def set_labels(page_id: str, payload: PageLabelsIn, user: User = Depends(current_user)) -> dict:
    """Várias escolhas de uma página num pedido só («Salvar alterações»).

    Cada escolha tem o seu resultado: as recusadas (409, 422, 403, 404) não
    impedem as outras. Um registro novo é indicado por `new:<marca>`; todas as
    escolhas com a mesma marca apontam para o mesmo registro criado.
    """
    pid = str(page_id)
    _lock(pid)
    try:
        batch = _LabelBatch.open(pid, user)
        results = []
        for item in payload.labels:
            rid = str(item.region_id)
            try:
                value = batch.apply(rid, item)
                results.append({"region_id": rid, "kind": item.kind, "ok": True, "status": 200, "value": value})
            except HTTPException as exc:
                results.append({"region_id": rid, "kind": item.kind, "ok": False, "status": exc.status_code,
                                "detail": exc.detail})
        created = batch.commit()
        for result in results:
            if result["ok"]:
                result["value"] = created.get(result["value"], result["value"])
        return {"results": results}
    finally:
        _unlock(pid)


class CompositionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["confirmed", "doubt"]
    note: str | None = Field(default=None, max_length=500)


@router.post("/records/{record_id}/composition")
def review_composition(record_id: UUID, payload: CompositionIn, user: User = Depends(current_user)) -> dict:
    """Vinho: "a composição deste registro foi conferida" (todas as páginas)."""
    rules.require(user, "segment.composition")
    client = pages._client()
    rows = client.table("records").select("id,record_type,document_id,is_verified").eq("id", str(record_id)).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Registro não encontrado.")
    record = rows[0]
    components = pages._select_in("regions", "record_id", [record["id"]], "id,region_type,capture_id")
    if not components:
        raise HTTPException(422, "O registro ainda não tem áreas associadas.")
    issues = composition_issues(record["record_type"], components)
    if payload.decision == "confirmed" and issues:
        raise HTTPException(422, issues[0])
    verified = payload.decision == "confirmed"
    from datetime import datetime, timezone
    client.table("records").update({"is_verified": verified,
                                    "verified_at": datetime.now(timezone.utc).isoformat() if verified else None}).eq(
        "id", record["id"]).execute()
    captures = pages._select_in("face_captures", "id", sorted({c["capture_id"] for c in components}), "id,image_id")
    page_id = sorted(c["image_id"] for c in captures)[0]
    rules.append_events(client, page_id, str(user.id), [{
        "kind": "segmentation", "event": "label", "label_kind": "composition", "id": record["id"],
        "value": payload.decision, "status": "confirmed" if verified else "uncertain",
        "note": " ".join((payload.note or "").split()) or None,
        "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    return {"record_id": record["id"], "verified": verified, "issues": issues}
