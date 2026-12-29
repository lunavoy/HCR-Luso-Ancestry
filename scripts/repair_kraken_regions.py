"""Repara páginas segmentadas antes de 02/12/2026, que ficaram sem regiões.

Até então o servidor descartava as regiões que o Kraken detecta e pendurava
todas as linhas num contêiner técnico invisível: a página parecia vazia no
editor. Este script relê o PAGE XML guardado no Storage (segment.xml), grava
as regiões propostas pela IA e move para elas as linhas que estão no
contêiner. Não roda o Kraken de novo e não toca em linhas de regiões humanas.

Uso:  .venv\\Scripts\\python.exe scripts\\repair_kraken_regions.py            (só mostra)
      .venv\\Scripts\\python.exe scripts\\repair_kraken_regions.py --apply    (grava)
"""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

import os  # noqa: E402

from database.annotations import pagexml_to_rows  # noqa: E402
from app.backend.app.api import pages  # noqa: E402


def repair(image: dict, apply: bool) -> tuple[int, int]:
    client = pages._client()
    capture = pages._ensure_capture(image)
    existing = pages._select_in("regions", "capture_id", [capture["id"]])
    orphan_ids = {row["id"] for row in existing if row.get("source_xml_id") == pages.ORPHAN_REGION_MARKER}
    if not orphan_ids:
        return 0, 0
    orphan_lines = {row["id"]: row for row in pages._select_in("lines", "region_id", sorted(orphan_ids), "id,region_id,polygon")}
    if not orphan_lines:
        return 0, 0
    bucket = image.get("storage_bucket") or os.getenv("SUPABASE_IMAGE_BUCKET", "pages")
    xml = client.storage.from_(bucket).download(image["pagexml_storage_path"])
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "page.xml"
        path.write_bytes(xml)
        parsed = pagexml_to_rows(path, image["id"])
    # Só as linhas que estão hoje no contêiner, com o polígono atual (pode ter sido ajustado).
    parsed["lines"] = [{**line, "polygon": orphan_lines[line["id"]]["polygon"] or line["polygon"]}
                       for line in parsed["lines"] if line["id"] in orphan_lines]
    # Sem âncoras humanas: o reparo não liga linhas a registros por contenção.
    regions, lines = pages.proposed_regions(parsed, [], capture["id"])
    moves = [line for line in lines if line.get("region_id") and line["region_id"] not in orphan_ids]
    if apply and regions:
        client.table("regions").upsert(regions, on_conflict="id").execute()
    if apply:
        by_region: dict[str, list[str]] = {}
        for line in moves:
            by_region.setdefault(line["region_id"], []).append(line["id"])
        for region_id, ids in by_region.items():
            for start in range(0, len(ids), 100):
                client.table("lines").update({"region_id": region_id}).in_("id", ids[start:start + 100]).execute()
    return len(regions), len(moves)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="grava (sem isto só mostra o que faria)")
    parser.add_argument("--document", help="só um livro (id)")
    args = parser.parse_args()
    query = pages._client().table("images").select("*").not_.is_("pagexml_storage_path", "null")
    if args.document:
        query = query.eq("document_id", args.document)
    images = query.order("document_id").order("digital_order").execute().data or []
    total_regions = total_lines = 0
    for image in images:
        try:
            regions, moved = repair(image, args.apply)
        except Exception as exc:  # uma página com problema não para as outras
            print(f"! página {image['id']}: {exc}")
            continue
        if regions or moved:
            print(f"{image['id']} (p. {image.get('digital_order')}): {regions} regiões, {moved} linhas")
        total_regions += regions
        total_lines += moved
    print(f"{'Gravado' if args.apply else 'Simulação'}: {total_regions} regiões, {total_lines} linhas em {len(images)} páginas.")


if __name__ == "__main__":
    main()
