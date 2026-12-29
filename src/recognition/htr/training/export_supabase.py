"""Exporta as linhas verificadas no Supabase para labels.csv + recortes PNG.

Uso: python -m recognition.htr.training.export_supabase
Depois: prepare_dataset -> train.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
from collections import defaultdict
from datetime import datetime

from PIL import Image, ImageOps

from .. import config, store
from app.backend.app.core.segmentation_review import enrich_training_lines
from app.backend.app.core.training_sources import attach_page_sources, is_training_eligible, mark_returned

PREFIX = "sb-"


def _is_public_key(key: str) -> bool:
    if key.startswith("sb_publishable_"):
        return True
    parts = key.split(".")
    if len(parts) != 3:
        return False
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except ValueError:
        return False
    return payload.get("role") == "anon"


def supabase_client():
    from dotenv import load_dotenv
    from supabase import create_client

    load_dotenv(config.ROOT / ".env")
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit("Configure SUPABASE_URL e SUPABASE_SECRET_KEY no .env da raiz do projeto.")
    if _is_public_key(key):
        raise SystemExit("SUPABASE_SECRET_KEY contém a chave pública (publishable/anon); "
                         "com RLS a view volta vazia. Use a secret/service_role key.")
    return create_client(url, key)


def _points(raw) -> list[tuple[float, float]]:
    points = []
    for point in raw or []:
        if isinstance(point, dict):
            points.append((float(point["x"]), float(point["y"])))
        else:
            points.append((float(point[0]), float(point[1])))
    return points


def crop_box(points, width: int, height: int, pad: int = 4) -> tuple[int, int, int, int] | None:
    if len(points) < 2:
        return None
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    x0, y0 = max(0, int(min(xs)) - pad), max(0, int(min(ys)) - pad)
    x1, y1 = min(width, int(max(xs)) + pad), min(height, int(max(ys)) + pad)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    return x0, y0, x1 - x0, y1 - y0


def fetch_lines(client) -> list[dict]:
    rows, start, size = [], 0, 1000
    while True:
        batch = client.table("v_training_lines").select("*").range(start, start + size - 1).execute().data or []
        rows += batch
        if len(batch) < size:
            return rows
        start += size


def fetch_reserved_lines(client) -> tuple[dict, list[dict]]:
    """Retorna apenas linhas verificadas do livro atualmente reservado."""
    reservations = client.table("training_book_reservations").select(
        "id,document_id,reserved_by,reserved_at,expires_at").eq(
        "status", "reserved").order("reserved_at", desc=True).limit(1).execute().data or []
    if not reservations:
        raise SystemExit("Reserve um livro na página Treino HTR antes de exportar o conjunto.")
    reservation = reservations[0]
    expires = datetime.fromisoformat(reservation["expires_at"].replace("Z", "+00:00"))
    if expires <= datetime.now().astimezone():
        client.table("training_book_reservations").update({"status": "expired"}).eq(
            "id", reservation["id"]).execute()
        raise SystemExit("A reserva expirou. Reserve novamente antes de exportar.")
    reserved = [row for row in fetch_lines(client) if row.get("document_id") == reservation["document_id"]]
    lines = eligible_reserved_lines(mark_returned(client, attach_page_sources(client, enrich_training_lines(client, reserved))),
                                    reservation["document_id"])
    if not lines:
        raise SystemExit("O livro reservado não tem linhas humanas validadas com imagem acessível.")
    return reservation, lines


def eligible_reserved_lines(rows: list[dict], document_id: str) -> list[dict]:
    """Filtro repetido no importador e coberto por testes sem acesso ao Supabase."""
    return [row for row in rows
            if row.get("document_id") == document_id
            and row.get("is_verified") is True
            and is_training_eligible(row)]


def exported_versions(client, line_ids: list[str]) -> dict[str, dict]:
    """line_id → versão corrente da transcrição e assinatura do contorno."""
    from app.backend.app.core.segmentation_review import signature

    versions: dict[str, dict] = {}
    for start in range(0, len(line_ids), 200):
        chunk = line_ids[start:start + 200]
        for row in client.table("line_transcriptions").select("id,line_id,is_current").in_("line_id", chunk).execute().data or []:
            if row.get("is_current"):
                versions.setdefault(row["line_id"], {})["transcription_id"] = row["id"]
        for row in client.table("lines").select("id,polygon,baseline,region_id").in_("id", chunk).execute().data or []:
            versions.setdefault(row["id"], {})["geometry_signature"] = signature(row, "lines")
    return versions


def page_bytes(client, line: dict) -> bytes:
    """Bytes da página: Storage, ou baixados da fonte (DigitArq) e conferidos
    pelo sha256 registrado. Nada é gravado além do recorte de cada linha."""
    import hashlib
    import time

    if line.get("storage_bucket") and line.get("storage_path"):
        return client.storage.from_(line["storage_bucket"]).download(line["storage_path"])
    from app.backend.app.api.pages import _acquire_image_bytes

    time.sleep(0.5)  # gentileza com o arquivo: uma página de cada vez, com pausa
    data = _acquire_image_bytes({"source_url": line.get("source_url")})
    if line.get("sha256") and hashlib.sha256(data).hexdigest() != line["sha256"]:
        raise ValueError("a imagem na fonte mudou (sha256 diferente)")
    return data


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prune", action="store_true",
                    help="permite remover todas as linhas exportadas quando a view vier vazia")
    args = ap.parse_args()

    client = supabase_client()
    reservation, lines = fetch_reserved_lines(client)
    previous = store._read_rows()
    if not lines and any(row["id"].startswith(PREFIX) for row in previous) and not args.prune:
        raise SystemExit("A view v_training_lines voltou vazia; nada foi alterado no dataset local. "
                         "Se todas as linhas foram mesmo desverificadas, rode novamente com --prune.")

    # Resolve o escriba de cada linha: registro → livro de escriba único →
    # documento multi-escriba (grupo "doc:<id>") → sem etiqueta.
    doc_ids = {line.get("document_id") for line in lines if line.get("document_id")}
    doc_scribes: dict[str, set[str]] = {}
    if doc_ids:
        docs = (client.table("documents").select("id,scribe_id")
                .in_("id", sorted(doc_ids)).execute().data or [])
        for d in docs:
            if d.get("scribe_id"):
                doc_scribes.setdefault(d["id"], set()).add(d["scribe_id"])
        links = (client.table("document_scribes").select("document_id,scribe_id")
                 .in_("document_id", sorted(doc_ids)).execute().data or [])
        for link in links:
            doc_scribes.setdefault(link["document_id"], set()).add(link["scribe_id"])

    def _line_scribe(line: dict) -> str:
        doc_id = line.get("document_id")
        if line.get("record_scribe_id"):
            return str(line["record_scribe_id"])
        scribes = doc_scribes.get(doc_id, set())
        if len(scribes) == 1:
            return next(iter(scribes))
        if scribes:
            return f"doc:{doc_id}"
        return ""

    config.CROPS_DIR.mkdir(parents=True, exist_ok=True)
    by_image: dict[str, list[dict]] = defaultdict(list)
    for line in lines:
        by_image[str(line["page_id"])].append(line)

    exported, skipped, skipped_pages = [], 0, []
    now = datetime.now().isoformat(timespec="seconds")
    for page_id, page_lines in by_image.items():
        try:
            data = page_bytes(client, page_lines[0])
        except Exception as exc:  # fonte fora do ar ou imagem mudou: a página fica de fora
            skipped_pages.append({"page_id": page_id, "reason": str(getattr(exc, "detail", exc))[:200]})
            print(f"Página {page_id} ignorada: {skipped_pages[-1]['reason']}")
            continue
        with Image.open(io.BytesIO(data)) as raw:
            image = ImageOps.exif_transpose(raw).convert("RGB")
        for line in page_lines:
            box = crop_box(_points(line.get("polygon")), image.width, image.height)
            if not box:
                skipped += 1
                continue
            x, y, w, h = box
            uid = f"{PREFIX}{line['id']}"
            image.crop((x, y, x + w, y + h)).save(config.CROPS_DIR / f"{uid}.png")
            exported.append({"id": uid, "crop_file": f"{uid}.png", "text": line["corrected_text"].strip(),
                             "predicted": "", "confidence": "", "was_correct": "",
                             "source_image": str(line["page_id"]),
                             "document_id": str(line.get("document_id") or ""),
                             "line_id": str(line["id"]),
                             "scribe_id": _line_scribe(line),
                             "x": x, "y": y, "w": w, "h": h,
                             "timestamp": now})
        image.close()

    previous = store._read_rows()  # relê: o servidor Flask pode ter gravado durante os downloads
    local = [row for row in previous if not row["id"].startswith(PREFIX)]
    current_ids = {row["id"] for row in exported}
    for row in previous:
        if row["id"].startswith(PREFIX) and row["id"] not in current_ids:
            (config.CROPS_DIR / row["crop_file"]).unlink(missing_ok=True)
    rows = local + exported
    store._write_rows(rows)
    store._write_lexicon(rows)
    source_manifest = {
        "reservation_id": reservation["id"], "document_id": reservation["document_id"],
        "line_count": len(exported), "page_count": len({row["source_image"] for row in exported}),
        "line_ids": [row["line_id"] for row in exported],
        # Versões que entraram no conjunto do livro (texto integral validado e
        # contorno com peso 10): permite reconstituir o que foi usado no treino.
        "versions": exported_versions(client, [row["line_id"] for row in exported]),
        "rule": "geometria e texto integral com peso >= 10; imagem recuperável",
        "skipped_pages": skipped_pages,
    }
    config.ANNOTATIONS_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = config.ANNOTATIONS_DIR / "training-source.json"
    manifest_path.write_text(json.dumps(source_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    if not exported:
        print("Nenhuma linha verificada com transcrição no Supabase. "
              "Marque linhas como verificadas no editor e guarde a página.")
    print(f"Exportadas {len(exported)} linhas do Supabase ({skipped} ignoradas por polígono inválido); "
          f"{len(local)} confirmações locais mantidas. Total: {len(rows)} em {config.LABELS_CSV}")


if __name__ == "__main__":
    main()
