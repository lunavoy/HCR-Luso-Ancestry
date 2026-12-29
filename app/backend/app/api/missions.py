"""Primeira missão da Videira: "Traga um antepassado para a vila".

Um voluntário leva UM registro de batismo do contorno até a Vila 3D
(docs/human/product/plano-jornada-videira.md). Seis passos, conferidos pelo servidor:

1. contorno do registro confirmado (voto da segmentação, etapa áreas);
2. etiqueta "Registro de Batismo" + texto principal (`main_text`);
3. todas as linhas do registro conferidas (etapa linhas);
4. todas as palavras dessas linhas conferidas (etapa palavras);
5. nome do batizado, local e data encontrados no texto (menções humanas);
6. data escrita no formato dia/mês/ano (`record_content.event_date`).

Passo 7 = concluída: o batizado aparece na vila da freguesia do livro.
"""
from __future__ import annotations

import calendar
from datetime import date, datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from ..core.auth import current_user
from . import pages
from .records import _sync_persons, _upsert_content
from .segmentation import page_value

router = APIRouter(prefix="/api/missions", tags=["missions"])

STEPS = {
    1: ("regions", "Contornar o registro"),
    2: (None, "Dizer o que é"),
    3: ("lines", "Conferir as linhas"),
    4: ("words", "Conferir as palavras"),
    5: (None, "Encontrar 3 informações"),
    6: (None, "Escrever a data certa"),
    7: (None, "Concluída"),
}
# Áreas que podem ser um assento inteiro (as demais são número, margem, etc.).
CANDIDATE_TYPES = {"", "unclassified", "record", "main_text", "MainZone"}
MIN_LINES, MAX_LINES = 4, 40
BASIC_FIELDS = {"baptized_given_name": "Nome do batizado", "place": "Local do batismo",
                "event_datetime": "Data do batismo"}
MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto",
          "setembro", "outubro", "novembro", "dezembro"]


def _client():
    return pages._client()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _mission(mission_id: str, user: User) -> dict:
    rows = _client().table("missions").select("*").eq("id", mission_id).limit(1).execute().data or []
    if not rows or rows[0]["user_id"] != str(user.id):
        raise HTTPException(404, "Missão não encontrada.")
    return rows[0]


def _save(mission: dict, **fields) -> dict:
    fields["updated_at"] = _now()
    rows = _client().table("missions").update(fields).eq("id", mission["id"]).execute().data or []
    return rows[0] if rows else {**mission, **fields}


# --- escolha do batismo -------------------------------------------------------

def _baptism_documents() -> list[dict]:
    client = _client()
    collections = client.table("collections").select("id,place_id").eq("book_type", "batismo").execute().data or []
    if not collections:
        return []
    place_of = {c["id"]: c.get("place_id") for c in collections}
    documents = pages._select_in("documents", "collection_id", list(place_of), "id,title,collection_id")
    return [{**d, "place_id": place_of.get(d.get("collection_id"))} for d in documents]


def _taken_regions() -> set[str]:
    rows = _client().table("missions").select("region_id").in_("status", ["active", "done"]).execute().data or []
    return {row["region_id"] for row in rows}


def find_candidate(documents: list[dict], taken: set[str]) -> dict | None:
    """Primeiro assento (na ordem do livro) pronto para a missão."""
    client = _client()
    for document in sorted(documents, key=lambda d: d.get("title") or ""):
        images = client.table("images").select("id,digital_order,pagexml_storage_path").eq(
            "document_id", document["id"]).order("digital_order").execute().data or []
        images = [i for i in images if i.get("pagexml_storage_path")]
        if not images:
            continue
        captures = pages._select_in("face_captures", "image_id", [i["id"] for i in images], "id,image_id,is_primary")
        capture_page: dict[str, str] = {}
        for capture in sorted(captures, key=lambda c: not c.get("is_primary")):
            capture_page.setdefault(capture["image_id"], capture["id"])
        regions = pages._select_in("regions", "capture_id", list(capture_page.values()),
                                   "id,capture_id,region_type,record_id,reading_order,source_xml_id,polygon")
        regions = [r for r in regions if r["id"] not in taken and r.get("source_xml_id") != pages.ORPHAN_REGION_MARKER
                   and (r.get("region_type") or "") in CANDIDATE_TYPES and len(r.get("polygon") or []) >= 3]
        if not regions:
            continue
        line_rows = pages._select_in("lines", "region_id", [r["id"] for r in regions], "id,region_id", paginate=True)
        lines_of: dict[str, int] = {}
        for line in line_rows:
            lines_of[line["region_id"]] = lines_of.get(line["region_id"], 0) + 1
        record_ids = [r["record_id"] for r in regions if r.get("record_id")]
        records = {row["id"]: row for row in pages._select_in("records", "id", record_ids, "id,record_type")}
        with_person = {row["record_id"] for row in pages._select_in("record_persons", "record_id", record_ids, "record_id,role")
                       if row.get("role") == "referred"}
        page_of_capture = {cid: pid for pid, cid in capture_page.items()}
        order = {i["id"]: i.get("digital_order") or 0 for i in images}
        for region in sorted(regions, key=lambda r: (order.get(page_of_capture.get(r["capture_id"]), 0), r.get("reading_order") or 0)):
            if not MIN_LINES <= lines_of.get(region["id"], 0) <= MAX_LINES:
                continue
            record = records.get(region.get("record_id") or "")
            if record and (record.get("record_type") != "baptism" or record["id"] in with_person):
                continue
            return {"document": document, "page_id": page_of_capture[region["capture_id"]], "region": region}
    return None


# --- estado de cada passo ------------------------------------------------------

def _stage_status(mission: dict, user: User, stage: str) -> dict:
    """Itens da missão nessa etapa e quantos o voluntário já confirmou."""
    image = pages._image(mission["page_id"])
    items = page_value(image, str(user.id), stage)["items"] if stage == "regions" else []
    if stage == "regions":
        mine = [i for i in items if i["id"] == mission["region_id"]]
    else:
        lines = page_value(image, str(user.id), "lines")["items"]
        line_ids = {i["id"] for i in lines if i.get("parentId") == mission["region_id"]}
        if stage == "lines":
            mine = [i for i in lines if i["id"] in line_ids]
        else:
            words = page_value(image, str(user.id), "words")["items"]
            mine = [i for i in words if i.get("parentId") in line_ids]
    return {"total": len(mine), "confirmed": sum(i["status"] == "confirmed" for i in mine),
            "resolved": sum(i["status"] != "pending" for i in mine)}


def _place_name(place_id: str | None) -> str | None:
    if not place_id:
        return None
    rows = pages._select_in("places", "id", [place_id], "id,name")
    return rows[0]["name"] if rows else None


def _place_chain(place_id: str | None) -> list[str]:
    """Nomes de baixo para cima (freguesia, concelho, distrito): guia no mapa."""
    names: list[str] = []
    current = place_id
    for _ in range(4):
        if not current:
            break
        rows = pages._select_in("places", "id", [current], "id,name,parent_id")
        if not rows:
            break
        names.append(rows[0]["name"])
        current = rows[0].get("parent_id")
    return names


def _wire(mission: dict, user: User, detail: bool = True) -> dict:
    document = (pages._select_in("documents", "id", [mission["document_id"]], "id,title,collection_id") or [{}])[0]
    collection = (pages._select_in("collections", "id", [document.get("collection_id")], "id,place_id") or [{}])[0] \
        if document.get("collection_id") else {}
    page = pages._image(mission["page_id"])
    step = mission["step"]
    wire = {
        "id": mission["id"], "status": mission["status"], "step": step,
        "step_label": STEPS[step][1], "stage": STEPS[step][0],
        "document": {"id": document.get("id"), "title": document.get("title")},
        "page": {"id": page["id"], "number": page.get("digital_order"),
                 "width": page.get("width_px"), "height": page.get("height_px")},
        "region_id": mission["region_id"], "record_id": mission.get("record_id"),
        "person_id": mission.get("person_id"),
        "village": {"place_id": collection.get("place_id"), "name": _place_name(collection.get("place_id")),
                    "path": _place_chain(collection.get("place_id")) if mission["status"] == "done" else []},
        "counts": mission.get("counts") or {},
        "completed_at": mission.get("completed_at"),
    }
    if detail and mission["status"] == "active" and STEPS[step][0]:
        wire["progress"] = _stage_status(mission, user, STEPS[step][0])
    if mission.get("record_id"):
        content = pages._record_contents([mission["record_id"]]).get(mission["record_id"]) or {}
        wire["basics"] = {"baptized_given_name": content.get("baptized_given_name"),
                          "place": content.get("place"), "event_datetime": content.get("event_datetime"),
                          "event_date": content.get("event_date")}
    return wire


# --- rotas --------------------------------------------------------------------

@router.get("/current")
def current_mission(user: Annotated[User, Depends(current_user)]) -> dict | None:
    rows = _client().table("missions").select("*").eq("user_id", str(user.id)).in_(
        "status", ["active", "done"]).order("created_at", desc=True).limit(1).execute().data or []
    return _wire(rows[0], user) if rows else None


@router.get("/done")
def done_missions(user: Annotated[User, Depends(current_user)]) -> list[dict]:
    rows = _client().table("missions").select("*").eq("user_id", str(user.id)).eq(
        "status", "done").order("completed_at", desc=True).limit(20).execute().data or []
    return [_wire(row, user, detail=False) for row in rows]


@router.post("/start", status_code=201)
def start_mission(user: Annotated[User, Depends(current_user)]) -> dict:
    client = _client()
    active = client.table("missions").select("*").eq("user_id", str(user.id)).eq("status", "active").limit(1).execute().data or []
    if active:
        return _wire(active[0], user)
    candidate = find_candidate(_baptism_documents(), _taken_regions())
    if not candidate:
        raise HTTPException(409, "Ainda não há batismos prontos para a missão. A administração precisa segmentar um livro de batismos pela IA.")
    region = candidate["region"]
    try:
        rows = client.table("missions").insert({
            "user_id": str(user.id), "document_id": candidate["document"]["id"],
            "page_id": candidate["page_id"], "region_id": region["id"],
            "record_id": region.get("record_id"),
        }).execute().data or []
    except APIError as exc:
        raise HTTPException(409, "Outra pessoa acabou de pegar este batismo. Tente de novo.") from exc
    return _wire(rows[0], user)


@router.post("/{mission_id}/skip")
def skip_mission(mission_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """"Não é um batismo" ou contorno impossível: devolve e pega outro."""
    mission = _mission(mission_id, user)
    if mission["status"] != "active":
        raise HTTPException(409, "Esta missão já terminou.")
    _save(mission, status="abandoned")
    return start_mission(user)


@router.post("/{mission_id}/advance")
def advance(mission_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Conclui os passos de conferência (1, 3, 4) quando tudo foi confirmado."""
    mission = _mission(mission_id, user)
    stage = STEPS[mission["step"]][0]
    if mission["status"] != "active" or not stage:
        raise HTTPException(409, "Este passo se conclui pelo próprio formulário.")
    status = _stage_status(mission, user, stage)
    if not status["total"]:
        raise HTTPException(409, "Não há itens neste passo. Avise a administração.")
    if status["resolved"] < status["total"]:
        faltam = status["total"] - status["resolved"]
        raise HTTPException(409, f"Ainda falta conferir {faltam} {'item' if faltam == 1 else 'itens'}.")
    counts = {**(mission.get("counts") or {}), stage: status["confirmed"]}
    return _wire(_save(mission, step=mission["step"] + 1, counts=counts), user)


class TagIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_baptism: bool
    main_text: bool = True


@router.post("/{mission_id}/tag")
def tag(mission_id: str, payload: TagIn, user: Annotated[User, Depends(current_user)]) -> dict:
    mission = _mission(mission_id, user)
    if mission["status"] != "active" or mission["step"] != 2:
        raise HTTPException(409, "Este não é o passo de etiquetar.")
    if not payload.is_baptism:
        return skip_mission(mission_id, user)
    if not payload.main_text:
        raise HTTPException(422, "Confirme que o contorno é o texto principal do batismo.")
    client = _client()
    region = (client.table("regions").select("id,record_id").eq("id", mission["region_id"]).limit(1).execute().data or [None])[0]
    if not region:
        raise HTTPException(404, "O contorno desta missão foi apagado. Pule para outro batismo.")
    record_id = region.get("record_id")
    if record_id:
        client.table("records").update({"record_type": "baptism"}).eq("id", record_id).execute()
    else:
        record_id = (client.table("records").insert({
            "document_id": mission["document_id"], "record_type": "baptism", "completeness": "complete",
        }).execute().data or [{}])[0].get("id")
        if not record_id:
            raise HTTPException(500, "O banco não confirmou o registro.")
    client.table("regions").update({"region_type": "main_text", "record_id": record_id}).eq("id", region["id"]).execute()
    return _wire(_save(mission, step=3, record_id=record_id), user)


class MentionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_id: str | None = None
    token_start: int | None = Field(default=None, ge=0)
    token_end: int | None = Field(default=None, ge=0)
    text: str = Field(min_length=1, max_length=300)


class BasicsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    baptized_given_name: str = Field(min_length=1, max_length=120)
    place: str = Field(min_length=1, max_length=160)
    event_datetime: str = Field(min_length=1, max_length=300)
    mentions: dict[str, list[MentionIn]] = Field(default_factory=dict)


@router.put("/{mission_id}/basics")
def basics(mission_id: str, payload: BasicsIn, user: Annotated[User, Depends(current_user)]) -> dict:
    """Passo 5: só os 3 campos da Videira, gravados como leitura humana."""
    mission = _mission(mission_id, user)
    if mission["status"] != "active" or mission["step"] not in (5, 6) or not mission.get("record_id"):
        raise HTTPException(409, "Este não é o passo das 3 informações.")
    unknown = set(payload.mentions) - set(BASIC_FIELDS)
    if unknown:
        raise HTTPException(422, "Neste nível só é possível marcar o nome, o local e a data.")
    record_id = mission["record_id"]
    client = _client()
    group = f"mission:{mission_id}"
    client.table("record_field_mentions").delete().eq("record_id", record_id).eq("group_key", group).execute()
    rows = [{"record_id": record_id, "group_key": group, "field_name": field, "line_id": m.line_id,
             "token_start": m.token_start, "token_end": m.token_end, "text": " ".join(m.text.split()), "seq": seq}
            for field, mentions in payload.mentions.items() for seq, m in enumerate(mentions)]
    if rows:
        client.table("record_field_mentions").insert(rows).execute()
    document = (pages._select_in("documents", "id", [mission["document_id"]], "id,collection_id") or [{}])[0]
    collection = (pages._select_in("collections", "id", [document.get("collection_id")], "id,place_id") or [{}])[0] \
        if document.get("collection_id") else {}
    fields = {"baptized_given_name": " ".join(payload.baptized_given_name.split()),
              "place": " ".join(payload.place.split()),
              "event_datetime": " ".join(payload.event_datetime.split())}
    if collection.get("place_id"):
        fields["parish_id"] = collection["place_id"]
    _upsert_content(record_id, "baptism", fields, False)
    referred = client.table("record_persons").select("person_id").eq("record_id", record_id).eq("seq", 1).limit(1).execute().data or []
    person_id = referred[0]["person_id"] if referred else None
    counts = {**(mission.get("counts") or {}), "infos": 3}
    return _wire(_save(mission, step=6, person_id=person_id, counts=counts), user)


class DateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: int = Field(ge=1, le=31)
    month: int = Field(ge=1, le=12)
    year: int = Field(ge=1500, le=1950)


def normalize_date(payload: DateIn) -> date:
    last = calendar.monthrange(payload.year, payload.month)[1]
    if payload.day > last:
        raise HTTPException(422, f"{MONTHS[payload.month - 1].capitalize()} de {payload.year} só tem {last} dias.")
    return date(payload.year, payload.month, payload.day)


@router.put("/{mission_id}/date")
def set_date(mission_id: str, payload: DateIn, user: Annotated[User, Depends(current_user)]) -> dict:
    """Passo 6: a data como o banco entende; conclui a missão."""
    mission = _mission(mission_id, user)
    if mission["status"] != "active" or mission["step"] != 6 or not mission.get("record_id"):
        raise HTTPException(409, "Este não é o passo da data.")
    value = normalize_date(payload)
    client = _client()
    updated = client.table("record_content").update({"event_date": value.isoformat()}).eq(
        "record_id", mission["record_id"]).execute().data or []
    if not updated:
        raise HTTPException(409, "Encontre primeiro as 3 informações.")
    if not mission.get("person_id"):
        content = pages._record_contents([mission["record_id"]]).get(mission["record_id"]) or {}
        name = content.get("baptized_given_name")
        if name:
            _sync_persons(mission["record_id"], {1: {"seq": 1, "role": "referred", "name": name}}, replace=False)
    referred = client.table("record_persons").select("person_id").eq("record_id", mission["record_id"]).eq(
        "seq", 1).limit(1).execute().data or []
    counts = {**(mission.get("counts") or {}), "regions": 1}
    saved = _save(mission, step=7, status="done", completed_at=_now(), counts=counts,
                  person_id=referred[0]["person_id"] if referred else mission.get("person_id"))
    try:  # a vila relê o acervo: o novo morador aparece já na próxima visita
        from . import village
        village.invalidate_cache(str(user.id))
    except Exception:
        pass
    return _wire(saved, user)


@router.get("/{mission_id}/plaque")
def plaque(mission_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Placa do boneco na igreja: quem é e o que o voluntário fez para trazê-lo."""
    mission = _mission(mission_id, user)
    wire = _wire(mission, user, detail=False)
    basics_ = wire.get("basics") or {}
    event_date = basics_.get("event_date")
    date_label = None
    if event_date:
        value = date.fromisoformat(str(event_date)[:10])
        date_label = f"{value.day} de {MONTHS[value.month - 1]} de {value.year}"
    profile = _client().table("workspace_profiles").select("display_name").eq("user_id", str(user.id)).limit(1).execute().data or []
    name = profile[0]["display_name"] if profile else (user.user_metadata or {}).get("name") or "você"
    return {**wire, "name": basics_.get("baptized_given_name"), "date_label": date_label,
            "year": int(str(event_date)[:4]) if event_date else None,
            "place": basics_.get("place"), "contributor": name}


# --- exemplo resolvido ----------------------------------------------------------
# Batismo de José Maria (Tinhela, 1903), já corrigido e marcado pela equipe. A
# Videira aprende com ele antes de fazer o próprio registro; nada é gravado.
EXAMPLE_RECORD_ID = "40c9ce39-f5d2-4162-8007-4baa46b989ef"
EXAMPLE_FIELDS = {"baptized_given_name": "baptized_given_name", "place": "place", "event_datetime": "event_datetime"}
EXAMPLE_DATE = {"day": 19, "month": 1, "year": 1903}


@router.get("/example")
def example(user: Annotated[User, Depends(current_user)]) -> dict:
    client = _client()
    mentions = client.table("record_field_mentions").select("field_name,line_id,token_start,token_end,text").eq(
        "record_id", EXAMPLE_RECORD_ID).execute().data or []
    if not mentions:
        raise HTTPException(404, "O exemplo resolvido não está disponível.")
    mentioned = [m for m in mentions if m.get("line_id")]
    line_rows = pages._select_in("lines", "id", sorted({m["line_id"] for m in mentioned}), "id,region_id,reading_order")
    if not line_rows:
        raise HTTPException(404, "As linhas do exemplo não foram encontradas.")
    # Só o texto principal: a área onde está o nome do batizado (a nota da margem fica de fora).
    by_line = {row["id"]: row for row in line_rows}
    name_line = next((m["line_id"] for m in mentioned if m["field_name"] == "baptized_given_name"), mentioned[0]["line_id"])
    main_region = by_line.get(name_line, line_rows[0])["region_id"]
    region_ids = [main_region]
    orders = [row.get("reading_order") or 0 for row in line_rows if row["region_id"] == main_region]
    first, last = min(orders), max(orders) + 4  # até o fim do assento (assinaturas)
    lines = [row for row in pages._select_in("lines", "region_id", region_ids, "id,region_id,polygon,reading_order")
             if first <= (row.get("reading_order") or 0) <= last]
    lines.sort(key=lambda row: row.get("reading_order") or 0)
    texts = {row["line_id"]: row["text"] for row in pages._select_in(
        "line_transcriptions", "line_id", [row["id"] for row in lines], "line_id,text,is_current") if row.get("is_current")}
    region = (pages._select_in("regions", "id", [region_ids[0]], "id,capture_id") or [{}])[0]
    capture = (pages._select_in("face_captures", "id", [region.get("capture_id")], "id,image_id") or [{}])[0]
    content = pages._record_contents([EXAMPLE_RECORD_ID]).get(EXAMPLE_RECORD_ID) or {}
    return {
        "page_id": capture.get("image_id"),
        "lines": [{"id": row["id"], "polygon": row.get("polygon") or [], "text": texts.get(row["id"], "")} for row in lines],
        "marks": [{"field": EXAMPLE_FIELDS[m["field_name"]], "line_id": m["line_id"], "token_start": m["token_start"],
                   "token_end": m["token_end"], "text": m["text"]} for m in mentioned if m["field_name"] in EXAMPLE_FIELDS
                  and by_line.get(m["line_id"], {}).get("region_id") == main_region],
        "values": {"baptized_given_name": content.get("baptized_given_name") or "José Maria",
                   "place": content.get("place"), "event_datetime": content.get("event_datetime")},
        "date": EXAMPLE_DATE,
    }
