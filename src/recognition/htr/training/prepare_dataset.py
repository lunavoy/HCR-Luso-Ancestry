"""Gera os splits de treinamento a partir de labels.csv."""
import argparse
import csv
import hashlib
import json
import math
import random
from datetime import datetime, timezone

from .. import config


def _split(rows: list[dict], val_ratio: float, test_ratio: float, seed: int):
    """Divide por página para reduzir vazamento; fallback por linha se há poucas páginas."""
    if not 0 < val_ratio < 1 or not 0 < test_ratio < 1 or val_ratio + test_ratio >= 1:
        raise ValueError("val-ratio e test-ratio devem ser positivos e somar menos que 1.")
    rng = random.Random(seed)
    page_groups = sorted({row.get("source_image") for row in rows if row.get("source_image")})
    if len(page_groups) >= 3:
        rng.shuffle(page_groups)
        test_count = max(1, math.ceil(len(page_groups) * test_ratio))
        val_count = max(1, math.ceil(len(page_groups) * val_ratio))
        while test_count + val_count >= len(page_groups):
            if val_count > 1: val_count -= 1
            elif test_count > 1: test_count -= 1
            else: break
        test_pages = set(page_groups[:test_count])
        val_pages = set(page_groups[test_count:test_count + val_count])
        test = [row for row in rows if row.get("source_image") in test_pages]
        val = [row for row in rows if row.get("source_image") in val_pages]
        train = [row for row in rows if row.get("source_image") not in test_pages | val_pages]
    else:
        shuffled = rows[:]
        rng.shuffle(shuffled)
        test_count = max(1, math.ceil(len(rows) * test_ratio))
        val_count = max(1, math.ceil(len(rows) * val_ratio))
        while test_count + val_count >= len(rows):
            if val_count > 1: val_count -= 1
            elif test_count > 1: test_count -= 1
            else: break
        test = shuffled[:test_count]
        val = shuffled[test_count:test_count + val_count]
        train = shuffled[test_count + val_count:]
    if not train or not val or not test:
        raise ValueError("São necessárias pelo menos 3 linhas para gerar treino, validação e teste.")
    return train, val, test


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--val-ratio", type=float, default=0.1)
    ap.add_argument("--test-ratio", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=42)
    a = ap.parse_args()

    if not config.LABELS_CSV.exists():
        raise SystemExit(
            f"{config.LABELS_CSV} ainda nao existe. "
            "Coloque imagens em dataset/originals, inicie o servidor, "
            "confirme as transcricoes humanas e tente novamente."
        )

    source_manifest_path = config.ANNOTATIONS_DIR / "training-source.json"
    if not source_manifest_path.exists():
        raise SystemExit("Exporte primeiro o livro reservado: python -m recognition.htr.training.export_supabase")
    source_manifest = json.loads(source_manifest_path.read_text(encoding="utf-8"))
    with open(config.LABELS_CSV, newline="", encoding="utf-8") as f:
        all_rows = list(csv.DictReader(f))
    reserved_line_ids = set(source_manifest.get("line_ids") or [])
    rows = [row for row in all_rows if row.get("line_id") in reserved_line_ids]
    if not rows:
        raise SystemExit("O livro reservado não tem linhas exportadas. Confira a prévia e confirme linhas no editor.")
    if any(row.get("document_id") != source_manifest.get("document_id") for row in rows):
        raise SystemExit("O CSV contém linhas de outro livro; exporte novamente o livro reservado.")
    try:
        train, val, test = _split(rows, a.val_ratio, a.test_ratio, a.seed)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    config.DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    output_hash = hashlib.sha256()
    for name, part in (("train", train), ("val", val), ("test", test)):
        with open(config.DATASETS_DIR / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
            fields = ["crop_file", "text", "line_id", "source_image", "document_id"]
            w = csv.DictWriter(f, fields)
            w.writeheader()
            w.writerows({key: r.get(key, "") for key in fields} for r in part)
        output_hash.update((config.DATASETS_DIR / f"{name}.csv").read_bytes())
    manifest = {
        **source_manifest, "train_lines": len(train), "validation_lines": len(val),
        "test_lines": len(test), "page_count": len({r.get("source_image") for r in rows}),
        "dataset_sha256": output_hash.hexdigest(), "seed": a.seed,
        "val_ratio": a.val_ratio, "test_ratio": a.test_ratio,
        "prepared_at": datetime.now(timezone.utc).isoformat(),
    }
    (config.DATASETS_DIR / "dataset-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Livro {source_manifest.get('document_id')}: train {len(train)} | val {len(val)} | test {len(test)} | páginas {manifest['page_count']}")


if __name__ == "__main__":
    main()
