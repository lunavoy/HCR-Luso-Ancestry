"""Leitor de letras: exporta recortes das linhas corrigidas, treina e confere.

Roda no PC com a IA (GPU). Usa as transcrições humanas atuais: o alinhamento
forçado acha cada letra do texto corrigido na imagem; os recortes rotulados
treinam o leitor; o leitor relê as linhas e aponta letras para conferir.

Uso:
  .venv\\Scripts\\python.exe scripts\\glyph_reader.py export [--document ID] [--limit 3000]
  .venv\\Scripts\\python.exe scripts\\glyph_reader.py train [--epochs 30]
  .venv\\Scripts\\python.exe scripts\\glyph_reader.py check [--document ID] [--limit 200]
  .venv\\Scripts\\python.exe scripts\\glyph_reader.py all      (export + train)

Arquivos: recortes em data/processed/glyphs/ e modelo em models/glyphs/
(fora do git). Relatórios só com números e posições, sem imagens.
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts")]

import compare_models as base  # noqa: E402  (ambiente, .env, acesso ao banco)

from recognition.glyphs import reader as glyphs  # noqa: E402
from segmentation.kraken import device as kraken_device  # noqa: E402

DATA = ROOT / "data" / "processed" / "glyphs"


def corrected_lines(document: str | None, limit: int) -> tuple[dict[str, list[dict]], dict[str, dict]]:
    """Linhas com transcrição humana atual (corrigida por pessoas), agrupadas por página."""
    rows = [row for row in base._all("line_transcriptions", "id,line_id,text,is_verified", is_current=True, source="human")
            if base._nfc(row.get("text"))]
    rows.sort(key=lambda row: not row.get("is_verified"))  # verificadas primeiro
    lines, images = base._page_of_lines([row["line_id"] for row in rows])
    if document:
        images = {key: value for key, value in images.items() if value.get("document_id") == document}
    by_page: dict[str, list[dict]] = defaultdict(list)
    count = 0
    for row in rows:
        line = lines.get(row["line_id"])
        if not line or line.get("page_id") not in images or len(line.get("baseline") or []) < 2:
            continue
        by_page[line["page_id"]].append({**line, "text": base._nfc(row["text"])})
        count += 1
        if count >= limit:
            break
    return by_page, images


def _aligned_pages(document: str | None, limit: int):
    import cv2
    import numpy as np
    from PIL import Image

    from segmentation.align_words import Aligner

    model = base.pages._ocr_model()
    if not model:
        raise SystemExit("Defina KRAKEN_OCR_MODEL no .env.")
    aligner = Aligner(model, device=kraken_device())
    by_page, images = corrected_lines(document, limit)
    print(f"{sum(len(v) for v in by_page.values())} linhas corrigidas em {len(by_page)} páginas.")
    cache: dict[str, bytes | None] = {}
    for page_id, lines in by_page.items():
        content = base._image_bytes(images[page_id], cache)
        if not content:
            continue
        with Image.open(io.BytesIO(content)) as image:
            image.load()
            chars = aligner.align(image, lines, level="chars")
        gray = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
        yield page_id, lines, chars, gray
        cache.pop(page_id, None)


def export(document: str | None, limit: int) -> Path:
    import numpy as np

    crops, labels, sources = [], [], []
    for page_id, lines, chars, gray in _aligned_pages(document, limit):
        for line in lines:
            for unit in chars.get(line["id"], []):
                image = glyphs.crop(gray, unit["polygon"])
                if image is not None:
                    crops.append(image.astype(np.float16))
                    labels.append(glyphs.label_of(unit["char"]))
                    sources.append(f"{line['id']}:{unit['index']}")
    if not crops:
        raise SystemExit("Nenhuma letra alinhada: corrija algumas linhas primeiro.")
    DATA.mkdir(parents=True, exist_ok=True)
    out = DATA / "crops.npz"
    np.savez_compressed(out, images=np.stack(crops), labels=np.array(labels), sources=np.array(sources))
    common = Counter(labels).most_common(12)
    print(f"{len(labels)} letras recortadas, {len(set(labels))} caracteres diferentes. Mais comuns: "
          + ", ".join(f"{c!r}×{n}" for c, n in common))
    return out


def train(epochs: int) -> dict:
    import numpy as np

    data = np.load(DATA / "crops.npz")
    report = glyphs.train(data["images"].astype(np.float32), [str(x) for x in data["labels"]],
                          glyphs.default_dir(ROOT), epochs=epochs)
    print(f"Leitor de letras: {report.classes} caracteres, {report.examples} exemplos, "
          f"acerto na validação {report.accuracy:.1%}.")
    return report.as_dict()


def check(document: str | None, limit: int) -> Path:
    reader = glyphs.Reader(glyphs.default_dir(ROOT))
    flagged, lines_checked = [], 0
    for page_id, lines, chars, gray in _aligned_pages(document, limit):
        for line in lines:
            if line["id"] not in chars:
                continue
            lines_checked += 1
            for item in reader.check(gray, line["text"], chars[line["id"]]):
                flagged.append({"page_id": page_id, "line_id": line["id"], **item})
    out_dir = ROOT / "data" / "processed" / "glyph-checks"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{datetime.now(timezone.utc):%Y%m%d-%H%M%S}.json"
    out.write_text(json.dumps({"lines": lines_checked, "flagged": flagged}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{lines_checked} linhas conferidas; {len(flagged)} letras para olhar de novo.")
    for item in flagged[:15]:
        print(f"  «{item['context']}»: texto {item['text']!r}, leitor {item['reader']!r} ({item['confidence']:.0%})")
    print(f"Relatório: {out}")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["export", "train", "check", "all"])
    parser.add_argument("--document")
    parser.add_argument("--limit", type=int, default=3000, help="máximo de linhas")
    parser.add_argument("--epochs", type=int, default=30)
    args = parser.parse_args()
    if args.step in ("export", "all"):
        export(args.document, args.limit)
    if args.step in ("train", "all"):
        train(args.epochs)
    if args.step == "check":
        check(args.document, args.limit)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
