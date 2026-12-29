"""De onde vêm os bytes de cada página usada no treino.

As páginas da v1.0 são importadas por URL (DigitArq): o banco guarda
`source_url` e `sha256`, não a imagem. O treino aceita a página quando há
imagem no Storage ou uma fonte remota permitida com hash de referência; o
worker baixa, confere o hash e descarta a imagem no fim.
"""
from __future__ import annotations

from urllib.parse import urlparse

REMOTE_HOSTS = {"digitarq.arquivos.pt"}


def remote_allowed(url: str | None) -> bool:
    try:
        parsed = urlparse(url or "")
    except ValueError:
        return False
    return parsed.scheme == "https" and parsed.hostname in REMOTE_HOSTS


def has_image_source(row: dict) -> bool:
    if row.get("storage_bucket") and row.get("storage_path"):
        return True
    return bool(row.get("sha256")) and remote_allowed(row.get("source_url"))


def attach_page_sources(client, rows: list[dict]) -> list[dict]:
    """Acrescenta `source_url` e `sha256` da página a cada linha (a view não os traz)."""
    page_ids = sorted({str(row["page_id"]) for row in rows if row.get("page_id")})
    pages: dict[str, dict] = {}
    for start in range(0, len(page_ids), 200):
        chunk = page_ids[start:start + 200]
        for page in client.table("images").select("id,source_url,sha256").in_("id", chunk).execute().data or []:
            pages[str(page["id"])] = page
    return [{**row, **{key: value for key, value in pages.get(str(row.get("page_id")), {}).items() if key != "id"}}
            for row in rows]


# Regra única de elegibilidade para a prévia, a estatística e o exportador HTR
# (docs/human/product/etapas-e-niveis-de-contribuicao.md, "Validação por peso e uso no
# treinamento"): na linha, tanto a geometria usada no recorte quanto o texto
# integral precisam ter atingido peso 10, e a imagem precisa ser recuperável.
EXCLUSION_LABELS = {
    "returned": "devolvida pela administração para nova revisão",
    "text": "texto integral ainda não validado",
    "geometry": "contorno da linha sem peso 10",
    "polygon": "contorno inválido para recorte",
    "image": "imagem indisponível ou sem referência conferível",
}


def exclusion_reason(row: dict, geometry_threshold: int = 10) -> str | None:
    # Curadoria: a administração devolveu esta versão da linha (core/curation.py).
    if row.get("curation") == "returned":
        return "returned"
    polygon = row.get("polygon") or []
    if not (row.get("is_verified") and row.get("transcription_source") == "human"
            and (row.get("corrected_text") or "").strip()):
        return "text"
    if not isinstance(polygon, list) or len(polygon) < 3:
        return "polygon"
    weight = row.get("geometry_weight")
    if weight is None:  # linhas sem a contagem ponderada: falha fechada
        weight = 0
    if weight < geometry_threshold:
        return "geometry"
    if not has_image_source(row):
        return "image"
    return None


def mark_returned(client, rows: list[dict]) -> list[dict]:
    """Marca as linhas devolvidas pela administração na versão corrente."""
    from .curation import returned_lines

    held = returned_lines(client, rows)
    return [{**row, "curation": "returned"} if row.get("id") in held else row for row in rows]


def is_training_eligible(row: dict) -> bool:
    return exclusion_reason(row) is None
