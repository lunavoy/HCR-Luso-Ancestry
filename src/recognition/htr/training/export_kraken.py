"""Exporta linhas verificadas do Supabase para treino do Kraken (ketos).

Gera o formato `path` do ketos: para cada linha verificada, um recorte PNG da
página e um arquivo `.gt.txt` com a transcrição. O split treino/validação é
feito por escriba (a mão real), depois por documento (livro), com fallback
para página e linha — mesma regra de prepare_dataset.py.

Uso: python -m recognition.htr.training.export_kraken
Depois: ketos train -i <modelo.mlmodel> -o models/kraken/finetuned \
         --format-type path --augment -e dataset/kraken_lines/val_manifest.txt \
         'dataset/kraken_lines/train/*.png'
"""
from __future__ import annotations

import argparse
import io
import math
import random
from collections import defaultdict

from PIL import Image, ImageOps

from .. import config
from .export_supabase import crop_box, fetch_reserved_lines, supabase_client, _points


def _split(rows: list[dict], val_ratio: float, seed: int) -> tuple[list[dict], list[dict]]:
    """Separa em (train, val) por escriba → documento → página → aleatório.

    O escriba é a unidade correta de generalização: linhas da mesma mão não
    devem vazar entre treino e validação. Quando o livro ainda não tem
    escriba identificado, cai para o documento como proxy.
    """
    rng = random.Random(seed)

    def split_by(key_fn, min_groups: int):
        groups = sorted({key_fn(r) for r in rows})
        if len(groups) < min_groups:
            return None
        rng.shuffle(groups)
        val_groups = set(groups[:max(1, math.ceil(val_ratio * len(groups)))])
        return ([r for r in rows if key_fn(r) not in val_groups],
                [r for r in rows if key_fn(r) in val_groups])

    for key_fn, minimum in (
        (lambda r: r.get("scribe_id") or r.get("document_id") or r["page_id"], 5),  # escriba/livro
        (lambda r: r["page_id"], 5),                            # página
    ):
        result = split_by(key_fn, minimum)
        if result:
            return result
    shuffled = rows[:]
    rng.shuffle(shuffled)
    cut = max(1, int(len(shuffled) * (1 - val_ratio)))
    return shuffled[:cut], shuffled[cut:]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--val-ratio", type=float, default=0.15)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--pad", type=int, default=6,
                    help="margem extra ao redor do polígono da linha")
    ap.add_argument("--prune", action="store_true",
                    help="remove PNGs/gt.txt de linhas que saíram da view")
    args = ap.parse_args()

    client = supabase_client()
    reservation, lines = fetch_reserved_lines(client)

    # Resolve o escriba de cada linha em 3 níveis:
    #   1. records.scribe_id — quem assinou o registro (transição no livro);
    #   2. documento com um único escriba — documento_scribes ∪ scribe_id;
    #   3. livro multi-escriba sem etiqueta de registro fica inteiro num grupo.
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
    for line in lines:
        doc_id = line.get("document_id")
        scribes = doc_scribes.get(doc_id, set())
        if line.get("record_scribe_id"):
            line["scribe_id"] = line["record_scribe_id"]
        elif len(scribes) == 1:
            line["scribe_id"] = next(iter(scribes))
        else:
            # Sem etiqueta fina: documento inteiro vira o grupo de split.
            line["scribe_id"] = f"doc:{doc_id}" if scribes else None

    out = config.KRAKEN_LINES_DIR
    train_dir, val_dir = out / "train", out / "val"
    for d in (train_dir, val_dir):
        d.mkdir(parents=True, exist_ok=True)

    train_rows, val_rows = _split(lines, args.val_ratio, args.seed)
    assignments = {**{r["id"]: "val" for r in val_rows},
                   **{r["id"]: "train" for r in train_rows}}

    expected = {(train_dir if split == "train" else val_dir) / f"line_{str(r['id']).replace('-', '')[:16]}.png"
                for split, rows in (("train",train_rows),("val",val_rows)) for r in rows}
    existing = set(train_dir.glob("*.png")) | set(val_dir.glob("*.png"))
    if existing - expected and not args.prune:
        raise SystemExit("O diretório contém amostras de exportações anteriores ou outro split. Use --prune para reconciliar explicitamente antes do treino.")
    written = set()
    by_image: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for line in lines:
        by_image[(line["storage_bucket"], line["storage_path"])].append(line)

    exported, skipped = [], 0
    for (bucket, path), page_lines in by_image.items():
        data = client.storage.from_(bucket).download(path)
        with Image.open(io.BytesIO(data)) as raw:
            image = ImageOps.exif_transpose(raw).convert("RGB")
        for line in page_lines:
            box = crop_box(_points(line.get("polygon")), image.width, image.height, pad=args.pad)
            if not box:
                skipped += 1
                continue
            x, y, w, h = box
            uid = f"line_{str(line['id']).replace('-', '')[:16]}"
            split = assignments.get(line["id"], "train")
            target = (val_dir if split == "val" else train_dir) / f"{uid}.png"
            target.parent.mkdir(parents=True, exist_ok=True)
            image.crop((x, y, x + w, y + h)).save(target)
            target.with_name(target.stem + ".gt.txt").write_text(
                line["corrected_text"].strip(), encoding="utf-8")
            exported.append((split, line["id"]))
            written.add(target)
        image.close()

    # Manifest de validação para `ketos train -e` (um caminho de imagem por linha).
    manifest = out / "val_manifest.txt"
    val_images = sorted(p for p in written if p.parent == val_dir)
    manifest.write_text("\n".join(str(p) for p in val_images) + "\n", encoding="utf-8")

    # Compare paths (including split), never the stale directory contents itself.
    stale = (set(train_dir.glob("*.png")) | set(val_dir.glob("*.png"))) - written
    if stale and not args.prune:
        raise SystemExit("Há recortes sem exportação atual. Não treine antes de reconciliar com --prune.")
    if args.prune:
        for directory in (train_dir,val_dir):
            for artifact in list(directory.glob("*.png")) + list(directory.glob("*.gt.txt")):
                image_path = artifact if artifact.suffix == ".png" else artifact.with_name(artifact.name.removesuffix(".gt.txt") + ".png")
                if image_path not in written:
                    artifact.unlink(missing_ok=True)

    n_train = sum(1 for s, _ in exported if s == "train")
    n_val = sum(1 for s, _ in exported if s == "val")
    docs = {r.get("document_id") for r in lines if r.get("document_id")}
    print(f"Livro reservado {reservation['document_id']}: exportadas {len(exported)} linhas ({skipped} ignoradas): "
          f"{n_train} treino, {n_val} validação em {len(docs)} documento(s).")
    print(f"Dataset: {out}")
    print(f"Manifest de validação: {manifest} ({len(val_images)} imagens)")
    if n_val == 0:
        print("AVISO: validação vazia — com poucos documentos o split cai para "
              "página/linha. Junção de mais livros melhora a métrica.")


if __name__ == "__main__":
    main()
