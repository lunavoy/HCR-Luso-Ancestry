"""Visibilidade do acervo em consultas que passam pela chave de serviço."""
from fastapi import HTTPException

from .auth import is_workspace_admin


def visible_document_ids(user, ids) -> set[str]:
    ids = set(map(str, ids))
    if not ids or is_workspace_admin(user):
        return ids
    from ..api.pages import _select_in
    from ..api.workspace import _private_collection_ids

    private = _private_collection_ids()
    if not private:
        return ids
    return {row["id"] for row in _select_in("documents", "id", sorted(ids), "id,collection_id")
            if row.get("collection_id") not in private}


def visible_record_ids(user, record_ids) -> set[str]:
    ids = set(map(str, record_ids))
    if not ids or is_workspace_admin(user):
        return ids
    from ..api.pages import _select_in

    records = _select_in("records", "id", sorted(ids), "id,document_id")
    visible = visible_document_ids(user, (row["document_id"] for row in records))
    return {row["id"] for row in records if row["document_id"] in visible}


def ensure_visible_record(user, record_id: str) -> None:
    if record_id not in visible_record_ids(user, [record_id]):
        raise HTTPException(404, "Registro não encontrado.")
