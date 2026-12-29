"""Curadoria do treino (só administração): pontos e decisão por alvo.

- GET /api/curation/documents/{id}: resumo do livro por camada e por página.
- GET /api/curation/pages/{id}: áreas, linhas e palavras da página com o
  peso de cada medida, o estado («pronta», «perto», «abaixo», «devolvida») e
  a decisão da administração.
- PUT /api/curation/items: aprovar, devolver ou limpar a decisão de um alvo,
  para a versão vista (409 se mudou).
"""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from . import lapidar, pages
from ..core import contribution_rules as rules
from ..core import curation
from ..core.auth import current_user, is_workspace_admin

router = APIRouter(prefix="/api/curation", tags=["curation"])

IMAGE_COLUMNS = "id,document_id,digital_order,width_px,height_px,storage_bucket,storage_path,source_url,sha256,original_filename"
RULES = {
    "threshold": rules.THRESHOLD, "near": curation.NEAR,
    "lines": "Entra no treino a linha com contorno e texto integral validados (peso 10 cada) e imagem recuperável.",
    "regions": "Área pronta: contorno e função com peso 10.",
    "words": "Palavra pronta: contorno e leitura daquela ocorrência com peso 10.",
    "near_text": "Perto: já tem ao menos 5 pontos nas duas medidas.",
}


def _admin(user: User) -> None:
    if not is_workspace_admin(user):
        raise HTTPException(403, "A curadoria do treino é da administração.")


def _book_images(document_id: str) -> list[dict]:
    rows = pages._select_in("images", "document_id", [document_id], IMAGE_COLUMNS, paginate=True)
    return sorted(rows, key=lambda r: r.get("digital_order") or 0)


@router.get("/documents/{document_id}")
def book_summary(document_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    _admin(user)
    response.headers["Cache-Control"] = "no-store"
    images = _book_images(str(document_id))
    collected = curation.collect(pages, lapidar, images) if images else {}
    page_rows, totals = [], {kind: [] for kind in curation.TARGETS}
    for image in images:
        value = collected.get(image["id"], {"regions": [], "lines": [], "words": []})
        for kind in curation.TARGETS:
            totals[kind].extend(value[kind])
        page_rows.append({"id": image["id"], "number": image.get("digital_order"),
                          **{kind: curation.counts(value[kind]) for kind in curation.TARGETS}})
    return {"document_id": str(document_id), "rules": RULES,
            "totals": {kind: curation.counts(items) for kind, items in totals.items()},
            "pages": page_rows}


@router.get("/pages/{page_id}")
def page_detail(page_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    _admin(user)
    response.headers["Cache-Control"] = "no-store"
    return _page_value(str(page_id))


def _page_value(page_id: str) -> dict:
    image = pages._image(page_id)
    signed, collected = pages._gather(lambda: pages.with_image_urls([image])[0],
                                      lambda: curation.collect(pages, lapidar, [image]))
    value = collected[image["id"]]
    return {"page": {"id": image["id"], "document_id": image.get("document_id"), "number": image.get("digital_order"),
                     "width": image.get("width_px"), "height": image.get("height_px"),
                     "image_url": signed.get("image_url") or image.get("source_url")},
            "rules": RULES, **value,
            "counts": {kind: curation.counts(value[kind]) for kind in curation.TARGETS}}


class CurationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page_id: UUID
    target: Literal["regions", "lines", "words"]
    id: UUID
    decision: Literal["approved", "returned", "clear"]
    # Versão que a administração viu (contorno e texto/leitura).
    version: str = Field(min_length=8, max_length=128)
    note: str | None = Field(default=None, max_length=500)


@router.put("/items")
def decide(payload: CurationIn, user: User = Depends(current_user)) -> dict:
    _admin(user)
    pid, iid = str(payload.page_id), str(payload.id)
    value = _page_value(pid)
    item = next((row for row in value[payload.target] if row["id"] == iid), None)
    if not item:
        raise HTTPException(404, "Item não encontrado nesta página.")
    if item["version"] != payload.version:
        raise HTTPException(409, "Este item mudou desde que você o abriu. Confira de novo antes de decidir.")
    note = " ".join((payload.note or "").split())[:500] or None
    if payload.decision == "returned" and not note:
        raise HTTPException(422, "Diga o que precisa ser revisto ao devolver.")
    current = item["curation"] or {}
    if current.get("decision") != (None if payload.decision == "clear" else payload.decision) or current.get("note") != note:
        rules.append_events(pages._client(), pid, str(user.id), [{
            "kind": curation.KIND, "event": "decision", "target": payload.target, "id": iid,
            "decision": payload.decision, "version": payload.version, "note": note,
            "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    return _page_value(pid)
