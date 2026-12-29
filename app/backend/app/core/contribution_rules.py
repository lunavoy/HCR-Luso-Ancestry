"""Etapas, níveis e pesos do trabalho colaborativo.

Referência: docs/human/product/etapas-e-niveis-de-contribuicao.md.

- Três etapas: Segmentar (onde está a escrita), Lapidar (o que está escrito)
  e Contextualizar (o que aquilo documenta). A Vila é recompensa, não etapa.
- Três níveis cumulativos: Videira (peso 2) ⊂ Cacho (peso 5) ⊂ Vinho (peso 10).
  A administração é um papel separado e vale 10.
- Validação: peso acumulado >= 10 para o mesmo alvo, a mesma versão e a mesma
  decisão, com um voto ativo por conta (a última decisão de cada conta vale).
- Votos antigos sem peso gravado valem como Videira (convenção legada).

O servidor é quem decide: a interface só espelha estas regras.
"""
from __future__ import annotations

import json
import logging
import time
from typing import Iterable

from fastapi import HTTPException
from postgrest.exceptions import APIError

from .auth import is_workspace_admin, workspace_level

logger = logging.getLogger(__name__)

WEIGHTS = {"videira": 2, "cacho": 5, "vinho": 10, "admin": 10}
THRESHOLD = 10
LEGACY_WEIGHT = WEIGHTS["videira"]
LEVEL_NAMES = {"videira": "Videira", "cacho": "Cacho", "vinho": "Vinho", "admin": "Administração"}
_RANK = {"videira": 0, "cacho": 1, "vinho": 2, "admin": 3}


def level_of(user) -> str:
    if user is None or getattr(user, "app_metadata", None) is None:
        return "videira"
    return "admin" if is_workspace_admin(user) else workspace_level(user)


def weight_of(user) -> int:
    return WEIGHTS[level_of(user)]


def at_least(user, level: str) -> bool:
    return _RANK[level_of(user)] >= _RANK[level]


# Operações por etapa e o nível mínimo exigido (cumulativo).
OPERATIONS: dict[str, str] = {
    # Segmentar
    "segment.geometry": "videira",        # contornar, separar linhas, acrescentar palavras
    "segment.classify": "cacho",          # tipo de unidade e função da área
    "segment.associate": "cacho",         # record_id explícito
    "segment.composition": "vinho",       # composição, continuidade, outra face
    "segment.pericia": "vinho",
    # Lapidar
    "lapidar.word": "videira",            # corrigir/confirmar uma ocorrência
    "lapidar.suggest": "videira",         # leitura possível (não altera o texto)
    "lapidar.line": "cacho",              # editar e dar veredito sobre a linha inteira
    "lapidar.gabarito": "admin",          # fixar gabarito editorial
    # Contextualizar
    "context.basic": "videira",
    "context.explicit": "cacho",
    "context.hypothesis": "vinho",
}


def can(user, operation: str) -> bool:
    return at_least(user, OPERATIONS[operation])


def require(user, operation: str, message: str | None = None) -> None:
    if not can(user, operation):
        needed = LEVEL_NAMES[OPERATIONS[operation]]
        raise HTTPException(403, message or f"Esta operação exige o nível {needed}.")


def weight_sum(votes: dict[str, int]) -> int:
    return sum(votes.values())


def validated(votes: dict[str, int]) -> bool:
    return weight_sum(votes) >= THRESHOLD


def latest_by(events: Iterable[dict], key) -> dict:
    """Última decisão de cada chave (eventos já em ordem cronológica)."""
    latest: dict = {}
    for event in events:
        latest[key(event)] = event
    return latest


def event_weight(event: dict) -> int:
    value = event.get("weight")
    return int(value) if isinstance(value, (int, float)) and value > 0 else LEGACY_WEIGHT


# ---------------------------------------------------------------------------
# Contextualizar: campos da ficha por nível.
# ---------------------------------------------------------------------------

FIELD_GROUPS = {"person": "Pessoas", "date": "Datas", "place": "Local", "relation": "Relações e papéis",
                "detail": "Moradia, ocupação e outros"}

MENTIONED_EVENTS = {"mentioned_birth": "Nascimento", "mentioned_baptism": "Batismo",
                    "mentioned_marriage": "Casamento", "mentioned_death": "Óbito"}

# (campo, rótulo, grupo, nível mínimo)
CONTEXT_FIELDS: list[tuple[str, str, str, str]] = [
    ("baptized_given_name", "Nome do batizado", "person", "videira"),
    ("deceased_name", "Nome do falecido", "person", "videira"),
    ("spouse_a_name", "Noivo", "person", "videira"),
    ("spouse_b_name", "Noiva", "person", "videira"),
    ("spouse_a_age", "Idade do noivo no casamento", "detail", "cacho"),
    ("spouse_b_age", "Idade da noiva no casamento", "detail", "cacho"),
    ("spouse_a_origin", "Local de nascimento", "place", "cacho"),
    ("spouse_b_origin", "Local de nascimento", "place", "cacho"),
    ("spouse_a_occupation", "Profissão", "detail", "cacho"),
    ("spouse_b_occupation", "Profissão", "detail", "cacho"),
    ("spouse_a_widowhood", "Estado civil do noivo no evento", "detail", "cacho"),
    ("spouse_b_widowhood", "Estado civil da noiva no evento", "detail", "cacho"),
    ("spouse_a_residence", "Residência", "place", "cacho"),
    ("spouse_b_residence", "Residência", "place", "cacho"),
    ("spouse_a_father_name", "Pai do noivo", "person", "cacho"),
    ("spouse_b_father_name", "Pai da noiva", "person", "cacho"),
    ("spouse_a_mother_name", "Mãe do noivo", "person", "cacho"),
    ("spouse_b_mother_name", "Mãe da noiva", "person", "cacho"),
    ("spouse_a_late_partner_name", "Esposa falecida do noivo", "person", "cacho"),
    ("spouse_b_late_partner_name", "Marido falecido da noiva", "person", "cacho"),
    ("baptized_gender", "Sexo do batizado", "person", "videira"),
    ("legitimacy_status", "Condição de nascimento no assento", "detail", "cacho"),
    ("deceased_gender", "Sexo da pessoa falecida", "person", "videira"),
    ("spouse_a_gender", "Sexo do primeiro cônjuge", "person", "videira"),
    ("spouse_b_gender", "Sexo do segundo cônjuge", "person", "videira"),
    ("person_name", "Outro nome mencionado", "person", "videira"),
    ("event_datetime", "Data do evento", "date", "videira"),
    ("birth_datetime", "Data de nascimento declarada", "date", "videira"),
    ("place", "Local do evento", "place", "videira"),
    ("father_name", "Pai", "relation", "cacho"),
    ("mother_name", "Mãe", "relation", "cacho"),
    ("godfather_name", "Padrinho", "relation", "cacho"),
    ("godmother_name", "Madrinha", "relation", "cacho"),
    ("witness_a", "Testemunha", "relation", "cacho"),
    ("witness_b", "Segunda testemunha", "relation", "cacho"),
    ("paternal_grandfather", "Avô paterno", "relation", "cacho"),
    ("paternal_grandmother", "Avó paterna", "relation", "cacho"),
    ("maternal_grandfather", "Avô materno", "relation", "cacho"),
    ("maternal_grandmother", "Avó materna", "relation", "cacho"),
    ("relationship", "Outro parentesco declarado", "relation", "cacho"),
    ("signer", "Assinatura", "detail", "cacho"),
    ("scribe_name", "Padre que escreveu o assento", "relation", "cacho"),
    ("secondary_date", "Outra data e seu significado", "date", "cacho"),
    ("burial_datetime", "Data do enterro", "date", "cacho"),
    ("birth_place", "Local de nascimento", "place", "cacho"),
    ("person_birth_place", "Local de nascimento", "place", "cacho"),
    ("family_residence", "Residência", "detail", "cacho"),
    ("father_residence", "Residência", "detail", "cacho"),
    ("mother_residence", "Residência", "detail", "cacho"),
    ("father_occupation", "Profissão", "detail", "cacho"),
    ("mother_occupation", "Profissão", "detail", "cacho"),
    ("father_origin", "Local de nascimento", "detail", "cacho"),
    ("mother_origin", "Local de nascimento", "detail", "cacho"),
    ("person_residence", "Residência", "detail", "cacho"),
    ("person_occupation", "Profissão", "detail", "cacho"),
    ("person_civil_status", "Estado civil no evento", "detail", "cacho"),
    ("person_other_attribute", "Outro", "detail", "cacho"),
    ("person_kinship", "Relacionamento", "detail", "cacho"),
    ("person_age", "Idade", "detail", "cacho"),
    ("person_burial_place", "Local do sepultamento", "detail", "cacho"),
    ("person_will", "Deixou testamento", "detail", "cacho"),
    ("person_left_children", "Deixou filhos", "detail", "cacho"),
    ("person_last_sacraments", "Recebeu sacramentos", "detail", "cacho"),
    ("person_legitimacy_status", "Legitimidade", "detail", "cacho"),
    *((key, label, "detail", "cacho") for key, label in MENTIONED_EVENTS.items()),
    ("deceased_age", "Idade do falecido", "detail", "cacho"),
    ("cause_of_death", "Causa da morte", "detail", "cacho"),
]
FIELD_LEVEL = {name: level for name, _, _, level in CONTEXT_FIELDS}
FIELD_GROUP = {name: group for name, _, group, _ in CONTEXT_FIELDS}
FIELD_LABEL = {name: label for name, label, _, _ in CONTEXT_FIELDS}
# Campos que só fazem sentido em certos tipos de registro (os demais valem para todos).
FIELD_RECORD_TYPES = {
    "baptized_gender": {"baptism"}, "deceased_gender": {"death"},
    "spouse_a_gender": {"marriage"}, "spouse_b_gender": {"marriage"},
    "baptized_given_name": {"baptism"}, "godfather_name": {"baptism"}, "godmother_name": {"baptism"},
    "legitimacy_status": {"baptism"},
    "deceased_name": {"death"}, "burial_datetime": {"death"}, "deceased_age": {"death"}, "cause_of_death": {"death"},
    "spouse_a_name": {"marriage"}, "spouse_b_name": {"marriage"},
    "birth_datetime": {"baptism", "death"},
}
FIELD_RECORD_TYPES.update({field: {"death"} for field in
    ("person_burial_place", "person_will", "person_left_children", "person_last_sacraments")})
MARRIAGE_OPTIONAL_FIELDS = {
    f"spouse_{spouse}_{field}" for spouse in ("a", "b")
    for field in ("age", "origin", "occupation", "widowhood", "residence",
                  "father_name", "mother_name", "late_partner_name")
}
MARRIAGE_HIDDEN_FIELDS = {
    "father_name", "mother_name", "paternal_grandfather", "paternal_grandmother",
    "maternal_grandfather", "maternal_grandmother", "spouse_a_late_partner_name",
    "spouse_b_late_partner_name",
}
DEATH_HIDDEN_FIELDS = {"witness_a", "witness_b", "paternal_grandfather", "paternal_grandmother",
                       "maternal_grandfather", "maternal_grandmother"}
MARRIAGE_PERSON_ROLES = {
    "spouse_a_name": (1, "spouse_a"),
    "spouse_b_name": (2, "spouse_b"),
    "spouse_a_father_name": (122, "spouse_a_father"),
    "spouse_a_mother_name": (123, "spouse_a_mother"),
    "spouse_b_father_name": (124, "spouse_b_father"),
    "spouse_b_mother_name": (125, "spouse_b_mother"),
    "spouse_a_late_partner_name": (120, "late_wife"),
    "spouse_b_late_partner_name": (121, "late_husband"),
    "witness_a": (126, "witness"),
    "witness_b": (127, "witness"),
    "scribe_name": (128, "scribe"),
    "person_name": (129, "mentioned"),
}
BAPTISM_PERSON_ROLES = {
    "baptized_given_name": (1, "referred"), "father_name": (100, "father"), "mother_name": (101, "mother"),
    "paternal_grandfather": (102, "paternal_grandfather"), "paternal_grandmother": (103, "paternal_grandmother"),
    "maternal_grandfather": (104, "maternal_grandfather"), "maternal_grandmother": (105, "maternal_grandmother"),
    "godfather_name": (106, "godfather"), "godmother_name": (107, "godmother"), "scribe_name": (108, "scribe"),
    "witness_a": (126, "witness"), "witness_b": (127, "witness"),
}
DEATH_PERSON_ROLES = {
    "deceased_name": (1, "referred"), "father_name": (2, "father"), "mother_name": (3, "mother"),
    "scribe_name": (128, "scribe"),
}
MARRIAGE_VALUE_KINDS = {field: "person" for field in MARRIAGE_PERSON_ROLES}
for spouse in ("a", "b"):
    for suffix, kind in (("age", "age"), ("widowhood", "civil_status"), ("occupation", "occupation"),
                         ("origin", "place"), ("residence", "place")):
        MARRIAGE_VALUE_KINDS[f"spouse_{spouse}_{suffix}"] = kind
FIELD_RECORD_TYPES.update({field: {"marriage"} for field in MARRIAGE_OPTIONAL_FIELDS})
PERSON_ATTRIBUTES = {
    "person_age": "age", **dict.fromkeys(MENTIONED_EVENTS),
    "person_burial_place": "place", "person_will": "assertion", "person_left_children": "assertion",
    "person_last_sacraments": "assertion",
    "person_legitimacy_status": None,
    "person_birth_place": "place", "person_residence": "place", "person_occupation": "occupation", "person_civil_status": "civil_status",
    "person_kinship": None, "person_other_attribute": None, "signer": None,
}
CONTEXT_NAME_FIELDS = {
    "baptized_given_name", "deceased_name", "father_name", "mother_name", "godfather_name", "godmother_name",
    "paternal_grandfather", "paternal_grandmother", "maternal_grandfather", "maternal_grandmother",
    "scribe_name", "person_name", "witness_a", "witness_b",
} | MARRIAGE_PERSON_ROLES.keys()
# Estas afirmações têm origem e valor próprios na menção.
MENTION_ONLY_FIELDS = {"deceased_gender", "spouse_a_gender", "spouse_b_gender", "person_name", "relationship", "signer", "secondary_date"} | MARRIAGE_OPTIONAL_FIELDS | PERSON_ATTRIBUTES.keys()


def allowed_fields(user) -> list[str]:
    return [name for name, _, _, level in CONTEXT_FIELDS if at_least(user, level)]


def field_applies(field: str, record_type: str | None) -> bool:
    if record_type == "marriage" and field in MARRIAGE_HIDDEN_FIELDS:
        return False
    if record_type == "death" and field in DEATH_HIDDEN_FIELDS:
        return False
    types = FIELD_RECORD_TYPES.get(field)
    return types is None or record_type in types


def require_field(user, field: str, record_type: str | None = None) -> None:
    level = FIELD_LEVEL.get(field)
    if level is None:
        raise HTTPException(422, "Campo desconhecido para esta ficha.")
    if record_type is not None and not field_applies(field, record_type):
        raise HTTPException(422, f"O campo “{FIELD_LABEL[field]}” não se aplica a este tipo de registro.")
    if not at_least(user, level):
        raise HTTPException(403, f"O campo “{FIELD_LABEL[field]}” exige o nível {LEVEL_NAMES[level]}.")


BIRTH_PLACE_KINDS = {"freguesia", "freguesia_atual", "aldeia", "lugar", "concelho", "concelho_atual"}


def context_value_kind(field: str, record_type: str | None) -> str | None:
    if field == "birth_place":
        return "place"
    if field in PERSON_ATTRIBUTES:
        return PERSON_ATTRIBUTES[field]
    if (record_type == "baptism" and field in BAPTISM_PERSON_ROLES
            or record_type == "death" and field in DEATH_PERSON_ROLES
            or record_type in {"baptism", "death"} and field == "person_name"):
        return "person"
    return MARRIAGE_VALUE_KINDS.get(field) if record_type == "marriage" else None


def field_catalog(record_type: str | None = None) -> list[dict]:
    return [{"name": name, "label": label, "group": group, "group_label": FIELD_GROUPS[group], "level": level,
             "category": ("event" if name in MENTIONED_EVENTS else "attribute" if name in PERSON_ATTRIBUTES or name == "signer" else "name" if name in CONTEXT_NAME_FIELDS else "date" if group == "date"
                          else "place" if group == "place" or name.endswith(("_residence", "_origin")) else "attribute"),
             "person_attribute": name in PERSON_ATTRIBUTES,
             **({"value_kind": kind} if (kind := context_value_kind(name, record_type)) else {})}
            for name, label, group, level in CONTEXT_FIELDS
            if record_type is None or field_applies(name, record_type)]


# ---------------------------------------------------------------------------
# Eventos auditáveis (workspace_changes, migration 025): leitura por página.
# ---------------------------------------------------------------------------

# Uma linha de workspace_changes guarda, além dos eventos, as anotações
# inteiras antes/depois de cada gravação do editor. Nenhum leitor de eventos
# usa essas chaves; no livro de teste (7 mil itens) elas eram ~90% dos 9,8 MB
# que cada carga da segmentação baixava.
HEAVY_EVENT_KEYS = frozenset({"before", "after", "geometry_before"})
EVENTS_PAGE = 500           # linhas por página (keyset em id, sem offset)
EVENTS_REST_PAGE_IDS = 100  # o IN vai na URL do GET
EVENTS_RPC_PAGE_IDS = 1000  # a RPC recebe as páginas no corpo do POST
EVENTS_RPC = "workspace_events"  # migration 063
_RPC_RETRY_SECONDS = 300
_rpc_missing_at: float | None = None


def _event_rows_rpc(client, ids: list[str], kind: str, user_id: str | None) -> list[dict]:
    """Filtro e recorte no banco: só os eventos `kind`, sem HEAVY_EVENT_KEYS."""
    rows: list[dict] = []
    for start in range(0, len(ids), EVENTS_RPC_PAGE_IDS):
        after = 0
        while True:
            batch = client.rpc(EVENTS_RPC, {
                "p_page_ids": ids[start:start + EVENTS_RPC_PAGE_IDS], "p_kind": kind, "p_user_id": user_id,
                "p_after_id": after, "p_limit": EVENTS_PAGE,
            }).execute().data or []
            rows.extend(batch)
            if len(batch) < EVENTS_PAGE:
                break
            after = batch[-1]["id"]
    return rows


def _event_rows_rest(client, ids: list[str], kind: str, user_id: str | None) -> list[dict]:
    """Leitura direta da tabela, enquanto a migration 063 não estiver aplicada."""
    rows: list[dict] = []
    needle = json.dumps([{"kind": kind}], separators=(",", ":"))
    for start in range(0, len(ids), EVENTS_REST_PAGE_IDS):
        after = None
        while True:
            query = client.table("workspace_changes").select("id,user_id,page_id,created_at,changes").in_(
                "page_id", ids[start:start + EVENTS_REST_PAGE_IDS]).contains("changes", needle)
            if user_id is not None:
                query = query.eq("user_id", user_id)
            if after is not None:
                query = query.gt("id", after)
            batch = query.order("id").range(0, EVENTS_PAGE - 1).execute().data or []
            rows.extend(batch)
            if len(batch) < EVENTS_PAGE:
                break
            after = batch[-1]["id"]
    return rows


def _event_rows(client, ids: list[str], kind: str, user_id: str | None) -> list[dict]:
    global _rpc_missing_at
    rpc_due = _rpc_missing_at is None or time.monotonic() - _rpc_missing_at > _RPC_RETRY_SECONDS
    if rpc_due and callable(getattr(client, "rpc", None)):
        try:
            rows = _event_rows_rpc(client, ids, kind, user_id)
        except APIError as exc:
            if exc.code == "57014" and kind == "segmentation" and len(ids) > 1:
                return _event_rows_rest(client, ids, kind, user_id)
            if str(getattr(exc, "code", "")) not in {"PGRST202", "42883"}:
                raise
            if _rpc_missing_at is None:
                logger.warning("Função %s ausente (migration 063): lendo workspace_changes direto.", EVENTS_RPC)
            _rpc_missing_at = time.monotonic()
        else:
            _rpc_missing_at = None
            return rows
    return _event_rows_rest(client, ids, kind, user_id)


def events_for_pages(client, page_ids: list[str], kind: str, user_id: str | None = None) -> list[dict]:
    """Eventos `kind` das páginas, em ordem cronológica, com autor e data.

    Os eventos vêm sem HEAVY_EVENT_KEYS. A paginação é por chave (id > último),
    não por offset; com a migration 063 o livro inteiro vai numa só consulta.
    """
    ids = sorted({str(pid) for pid in page_ids if pid})
    if not ids:
        return []
    result: list[dict] = []
    for row in _event_rows(client, ids, kind, None if user_id is None else str(user_id)):
        result.extend({**{key: value for key, value in event.items() if key not in HEAVY_EVENT_KEYS},
                       "actor": row["user_id"], "at": row["created_at"], "pageId": row["page_id"], "order": row["id"]}
                      for event in row.get("changes") or [] if event.get("kind") == kind)
    return sorted(result, key=lambda e: (e["order"], e.get("seq", 0)))


def append_events(client, page_id: str, actor: str, events: list[dict]) -> None:
    if events:
        client.table("workspace_changes").insert({
            "page_id": str(page_id), "user_id": str(actor), "changes": events,
        }).execute()
