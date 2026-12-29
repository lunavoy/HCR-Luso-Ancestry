"""Fine-tuning do TrOCR."""
import argparse
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

import torch
from transformers import (Seq2SeqTrainer, Seq2SeqTrainingArguments, TrOCRProcessor,
                          VisionEncoderDecoderModel, default_data_collator)

from .. import config
from ..torch_config import configure_torch
from .dataset import WordDataset
from .export_supabase import supabase_client
from .metrics import compute_test_metrics


def _verify_reservation(client, manifest: dict) -> dict:
    rows = client.table("training_book_reservations").select(
        "id,document_id,expires_at,status").eq("id", manifest["reservation_id"]).eq(
        "status", "reserved").limit(1).execute().data or []
    if not rows or rows[0]["document_id"] != manifest["document_id"]:
        raise SystemExit("A reserva do livro mudou. Exporte novamente o conjunto reservado.")
    expires = datetime.fromisoformat(rows[0]["expires_at"].replace("Z", "+00:00"))
    if expires <= datetime.now(timezone.utc):
        raise SystemExit("A reserva expirou antes do início do treino.")
    return rows[0]


def main():
    configure_torch()
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch-size", type=int, default=8)
    ap.add_argument("--lr", type=float, default=5e-5)
    ap.add_argument("--from-base", action="store_true", help="ignora o modelo atual e parte do pre-treinado")
    a = ap.parse_args()

    train_csv, val_csv = config.DATASETS_DIR / "train.csv", config.DATASETS_DIR / "val.csv"
    test_csv = config.DATASETS_DIR / "test.csv"
    manifest_path = config.DATASETS_DIR / "dataset-manifest.json"
    if not train_csv.exists():
        raise SystemExit("Rode antes: python -m recognition.htr.training.prepare_dataset")
    if not val_csv.exists() or not test_csv.exists() or not manifest_path.exists():
        raise SystemExit("O conjunto reservado precisa de train.csv, val.csv, test.csv e dataset-manifest.json.")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not manifest.get("reservation_id") or not manifest.get("dataset_sha256"):
        raise SystemExit("O manifesto não identifica a reserva e o hash do conjunto.")

    if (config.CURRENT_MODEL / "config.json").exists() and not a.from_base:
        src, kw = str(config.CURRENT_MODEL), {}
        print("Continuando do modelo atual:", src)
    else:
        src, kw = config.BASE_MODEL, {"cache_dir": str(config.BASE_CACHE)}
        print("Partindo do modelo base:", src)
    processor = TrOCRProcessor.from_pretrained(src, **kw)
    model = VisionEncoderDecoderModel.from_pretrained(src, **kw)

    tok = processor.tokenizer
    for cfg in (model.config, model.generation_config):
        cfg.decoder_start_token_id = tok.cls_token_id
        cfg.pad_token_id = tok.pad_token_id
        cfg.eos_token_id = tok.sep_token_id
    model.config.vocab_size = model.config.decoder.vocab_size

    train_ds = WordDataset(train_csv, processor, train=True)
    val_ds = WordDataset(val_csv, processor) if val_csv.exists() else None
    if len(train_ds) < 2:
        raise SystemExit("Poucos exemplos para treinar.")
    has_val = val_ds is not None and len(val_ds) > 0

    version = f"run-{datetime.now():%Y%m%d-%H%M%S}"
    run_dir = config.FINETUNED_DIR / version
    args = Seq2SeqTrainingArguments(
        output_dir=str(run_dir),
        per_device_train_batch_size=a.batch_size, per_device_eval_batch_size=a.batch_size,
        num_train_epochs=a.epochs, learning_rate=a.lr, weight_decay=0.01,
        eval_strategy="epoch" if has_val else "no",
        save_strategy="epoch" if has_val else "no",
        save_total_limit=2, load_best_model_at_end=has_val,
        metric_for_best_model="eval_loss", greater_is_better=False,
        fp16=torch.cuda.is_available(), remove_unused_columns=False,
        logging_steps=20, report_to="none", predict_with_generate=True,
    )
    trainer = Seq2SeqTrainer(model=model, args=args, train_dataset=train_ds,
                             eval_dataset=val_ds if has_val else None,
                             data_collator=default_data_collator)
    test_ds = WordDataset(test_csv, processor)
    if len(test_ds) == 0:
        raise SystemExit("test.csv está vazio; não é possível registar métricas do teste.")
    client = supabase_client()
    reservation = _verify_reservation(client, manifest)
    run_row = client.table("training_runs").insert({
        "reservation_id": reservation["id"], "document_id": manifest["document_id"],
        "model_version": version, "base_model": src,
        "dataset_sha256": manifest["dataset_sha256"],
        "train_lines": len(train_ds), "validation_lines": len(val_ds) if val_ds else 0,
        "test_lines": len(test_ds), "page_count": int(manifest.get("page_count") or 0),
        "status": "running",
        "parameters": {"epochs": a.epochs, "batch_size": a.batch_size,
                        "learning_rate": a.lr, "seed": manifest.get("seed")},
    }).execute().data or []
    if not run_row:
        raise SystemExit("O Supabase não confirmou o registo do ciclo de treino.")
    run_id = run_row[0]["id"]
    try:
        trainer.train()
        final = run_dir / "final"
        model_to_save = trainer.model
        model_to_save.save_pretrained(final); processor.save_pretrained(final)
        predictions = trainer.predict(test_ds, metric_key_prefix="test").predictions
        token_ids = predictions[0] if isinstance(predictions, tuple) else predictions
        predicted_text = processor.batch_decode(token_ids, skip_special_tokens=True)
        metrics = compute_test_metrics(predicted_text, [row["text"] for row in test_ds.rows])
        shutil.copytree(final, config.CURRENT_MODEL, dirs_exist_ok=True)
        (run_dir / "run-manifest.json").write_text(json.dumps({
            **manifest, "model_version": version, "base_model": src,
            "parameters": {"epochs": a.epochs, "batch_size": a.batch_size, "learning_rate": a.lr},
            "test_metrics": metrics,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        client.table("training_runs").update({
            "status": "completed", "test_metrics": metrics,
            "completed_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", run_id).execute()
        print(f"Modelo {version} salvo em {final} e copiado para {config.CURRENT_MODEL}")
        print(f"Teste: CER {metrics['cer']:.3%} | WER {metrics['wer']:.3%} | exatidão {metrics['exact_match']:.1%}")
        print("Reinicie o servidor para usar o novo modelo.")
    except Exception as exc:
        if run_id:
            client.table("training_runs").update({
                "status": "failed", "error": str(exc)[:2000],
                "completed_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", run_id).execute()
        raise


if __name__ == "__main__":
    main()
