"""Compara modelos prontos do Kraken com o que as pessoas já validaram.

Não treina nada: só mede. Serve para escolher, entre modelos públicos (ou
um modelo nosso, depois do fine-tuning), o que erra menos neste acervo.

Leitura (`--model`): roda cada modelo de reconhecimento nas linhas com
transcrição humana verificada e mede CER/WER contra esse texto (mesmo
cálculo do painel Estatísticas: NFC, com acentos, maiúsculas e pontuação).

Segmentação (`--segmentation-model`): roda cada modelo de linhas nas
páginas em que todas as linhas foram verificadas ou desenhadas por pessoas
e mede quantas linhas de referência foram achadas (IoU >= 0,5).

O relatório (JSON, só números, sem textos nem imagens) vai para
data/processed/model-comparison/. Os modelos precisam estar no disco:
baixar um modelo do repositório (`kraken get DOI`) é uma decisão explícita.

Uso:
  .venv\\Scripts\\python.exe scripts\\compare_models.py --model caminho\\a.mlmodel --model caminho\\b.mlmodel
  .venv\\Scripts\\python.exe scripts\\compare_models.py --segmentation-model caminho\\seg.mlmodel --pages 20
"""
from __future__ import annotations

import argparse
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]
os.environ.setdefault("PYTHONUTF8", "1")

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from rapidfuzz.distance.Levenshtein import distance  # noqa: E402

from app.backend.app.api import pages  # noqa: E402
from database.annotations import pagexml_to_rows  # noqa: E402

REPORTS = ROOT / "data" / "processed" / "model-comparison"


def _nfc(text: str | None) -> str:
    return unicodedata.normalize("NFC", text or "").strip()


def _all(table: str, select: str, **filters) -> list[dict]:
    client = pages._client()
    rows, start = [], 0
    while True:
        query = client.table(table).select(select).order("id").range(start, start + 999)
        for key, value in filters.items():
            query = query.eq(key, value)
        chunk = query.execute().data or []
        rows.extend(chunk)
        if len(chunk) < 1000:
            return rows
        start += len(chunk)


def _page_of_lines(line_ids: list[str]) -> tuple[dict[str, dict], dict[str, dict]]:
    """linha → geometria e página; página → linha da tabela images."""
    lines = {row["id"]: row for row in pages._select_in("lines", "id", line_ids, "id,region_id,polygon,baseline,origin,is_verified")}
    regions = {row["id"]: row for row in pages._select_in("regions", "id", sorted({r["region_id"] for r in lines.values()}), "id,capture_id")}
    captures = {row["id"]: row for row in pages._select_in("face_captures", "id", sorted({r["capture_id"] for r in regions.values()}), "id,image_id")}
    images = {row["id"]: row for row in pages._select_in("images", "id", sorted({c["image_id"] for c in captures.values()}))}
    for line in lines.values():
        capture = captures.get(regions.get(line["region_id"], {}).get("capture_id"), {})
        line["page_id"] = capture.get("image_id")
    return lines, images


def _image_bytes(page: dict, cache: dict[str, bytes | None]) -> bytes | None:
    if page["id"] not in cache:
        try:
            cache[page["id"]] = pages._acquire_image_bytes(page)
        except Exception as exc:  # imagem só no navegador, fonte fora do ar...
            print(f"  página {page['id'][:8]} sem imagem acessível: {getattr(exc, 'detail', exc)}")
            cache[page["id"]] = None
    return cache[page["id"]]


# --- leitura ---------------------------------------------------------------

def compare_recognition(models: list[str], *, document: str | None, limit: int, device: str | None) -> list[dict]:
    from PIL import Image
    from kraken.configs import RecognitionInferenceConfig
    from kraken.containers import BaselineLine, Segmentation
    from kraken.ketos.util import to_ptl_device
    from kraken.tasks import RecognitionTaskModel

    references = [row for row in _all("line_transcriptions", "id,line_id,text", is_current=True, source="human", is_verified=True)
                  if _nfc(row.get("text"))]
    lines, images = _page_of_lines([row["line_id"] for row in references])
    if document:
        images = {key: value for key, value in images.items() if value.get("document_id") == document}
    references = [row for row in references if lines.get(row["line_id"], {}).get("page_id") in images
                  and len(lines[row["line_id"]].get("baseline") or []) >= 2][:limit]
    by_page: dict[str, list[dict]] = defaultdict(list)
    for row in references:
        by_page[lines[row["line_id"]]["page_id"]].append(row)
    print(f"Referência: {len(references)} linhas verificadas em {len(by_page)} páginas.")
    accelerator, devices = to_ptl_device(device or "auto")
    cache: dict[str, bytes | None] = {}
    results = []
    for model_path in models:
        started = time.time()
        model = RecognitionTaskModel.load_model(model_path)
        refs, hyps = [], []
        for page_id, rows in by_page.items():
            content = _image_bytes(images[page_id], cache)
            if content is None:
                continue
            segmentation = Segmentation(
                type="baselines", imagename="", text_direction="horizontal-lr", script_detection=False,
                lines=[BaselineLine(id=row["line_id"], baseline=[tuple(p) for p in lines[row["line_id"]]["baseline"]],
                                    boundary=[tuple(p) for p in lines[row["line_id"]]["polygon"]]) for row in rows])
            config = RecognitionInferenceConfig(accelerator=accelerator, device=devices, num_line_workers=0)
            with Image.open(io.BytesIO(content)) as image:
                image.load()
                predictions = [record.prediction for record in model.predict(image, segmentation, config)]
            for row, prediction in zip(rows, predictions):
                refs.append(_nfc(row["text"]))
                hyps.append(_nfc(prediction))
        chars = sum(len(r) for r in refs)
        words = sum(len(r.split()) for r in refs)
        result = {
            "model": Path(model_path).name, "path": str(model_path), "lines": len(refs),
            "corpus_cer": sum(distance(r, h) for r, h in zip(refs, hyps)) / chars if chars else None,
            "corpus_wer": sum(distance(r.split(), h.split()) for r, h in zip(refs, hyps)) / words if words else None,
            "exact_lines": sum(r == h for r, h in zip(refs, hyps)) / len(refs) if refs else None,
            "seconds": round(time.time() - started, 1),
        }
        results.append(result)
        print(f"  {result['model']}: CER {_pct(result['corpus_cer'])} · WER {_pct(result['corpus_wer'])} · "
              f"linhas exatas {_pct(result['exact_lines'])} · {result['lines']} linhas")
    return results


# --- segmentação -------------------------------------------------------------

def _iou(a: list, b: list) -> float:
    from shapely.geometry import Polygon

    try:
        pa, pb = Polygon(a).buffer(0), Polygon(b).buffer(0)
        union = pa.union(pb).area
        return pa.intersection(pb).area / union if union else 0.0
    except Exception:
        return 0.0


def _match(reference: list[list], found: list[list], threshold: float = 0.5) -> int:
    used: set[int] = set()
    hits = 0
    for ref in reference:
        best, score = None, threshold
        for index, cand in enumerate(found):
            if index in used:
                continue
            value = _iou(ref, cand)
            if value >= score:
                best, score = index, value
        if best is not None:
            used.add(best)
            hits += 1
    return hits


def compare_segmentation(models: list[str], *, document: str | None, limit_pages: int, device: str | None) -> list[dict]:
    candidates = _all("lines", "id,region_id,polygon,origin,is_verified")
    lines_by_region: dict[str, list[dict]] = defaultdict(list)
    for line in candidates:
        lines_by_region[line["region_id"]].append(line)
    lines, images = _page_of_lines([line["id"] for line in candidates])
    by_page: dict[str, list[dict]] = defaultdict(list)
    for line in lines.values():
        if line.get("page_id") in images:
            by_page[line["page_id"]].append(line)
    reference_pages = [page_id for page_id, rows in by_page.items()
                       if len(rows) >= 3 and all(r.get("is_verified") or r.get("origin") == "human" for r in rows)
                       and (not document or images[page_id].get("document_id") == document)][:limit_pages]
    print(f"Referência: {len(reference_pages)} páginas com todas as linhas conferidas por pessoas.")
    cache: dict[str, bytes | None] = {}
    results = []
    with tempfile.TemporaryDirectory() as directory:
        inputs = []
        for page_id in reference_pages:
            content = _image_bytes(images[page_id], cache)
            if content is None:
                continue
            suffix = Path(images[page_id].get("original_filename") or "p.jpg").suffix or ".jpg"
            path = Path(directory) / f"{page_id}{suffix}"
            path.write_bytes(content)
            inputs.append((page_id, path))
        for model_path in models:
            started = time.time()
            command = [pages.kraken_executable()] + (["-d", device] if device else []) + ["--pagexml"]
            for page_id, path in inputs:
                command += ["-i", str(path), str(path.with_suffix(f".{Path(model_path).stem}.xml"))]
            command += ["segment", "--baseline"] + (["-i", model_path] if model_path != "padrão" else [])
            completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                       env={**os.environ, "PYTHONUTF8": "1"})
            if completed.returncode:
                print(f"  {model_path}: Kraken falhou: {completed.stderr[-400:]}")
                continue
            reference_total = found_total = hits = 0
            for page_id, path in inputs:
                xml = path.with_suffix(f".{Path(model_path).stem}.xml")
                found = [row["polygon"] for row in pagexml_to_rows(xml, page_id)["lines"]] if xml.exists() else []
                reference = [row["polygon"] for row in by_page[page_id] if len(row.get("polygon") or []) >= 3]
                reference_total += len(reference)
                found_total += len(found)
                hits += _match(reference, found)
            recall = hits / reference_total if reference_total else None
            precision = hits / found_total if found_total else None
            f1 = 2 * precision * recall / (precision + recall) if precision and recall else None
            result = {"model": Path(model_path).name, "path": model_path, "pages": len(inputs),
                      "reference_lines": reference_total, "found_lines": found_total,
                      "recall": recall, "precision": precision, "f1": f1, "seconds": round(time.time() - started, 1)}
            results.append(result)
            print(f"  {result['model']}: achou {_pct(recall)} das linhas · {_pct(precision)} das detectadas são reais · F1 {_pct(f1)}")
    return results


def _pct(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", action="append", default=[], help="modelo de leitura (.mlmodel/.safetensors); repetir para comparar")
    parser.add_argument("--segmentation-model", action="append", default=[],
                        help="modelo de linhas; 'padrão' = blla do Kraken; repetir para comparar")
    parser.add_argument("--document", help="restringir a um livro (documents.id)")
    parser.add_argument("--limit", type=int, default=400, help="máximo de linhas de referência (leitura)")
    parser.add_argument("--pages", type=int, default=20, help="máximo de páginas de referência (segmentação)")
    parser.add_argument("--device", default=os.getenv("KRAKEN_DEVICE"), help="cpu, cuda:0...")
    args = parser.parse_args()
    recognition = args.model or ([pages._ocr_model()] if not args.segmentation_model and pages._ocr_model() else [])
    report = {"created_at": datetime.now(timezone.utc).isoformat(), "document": args.document,
              "note": "Medido contra produção revisada; não é um conjunto de teste independente."}
    if recognition:
        print("Leitura:")
        report["recognition"] = compare_recognition(recognition, document=args.document, limit=args.limit, device=args.device)
    if args.segmentation_model:
        print("Segmentação de linhas:")
        report["segmentation"] = compare_segmentation(args.segmentation_model, document=args.document,
                                                      limit_pages=args.pages, device=args.device)
    REPORTS.mkdir(parents=True, exist_ok=True)
    path = REPORTS / f"{datetime.now():%Y%m%d-%H%M%S}.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Relatório: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
