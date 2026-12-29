"""Worker de IA no PC com GPU: segmentação Kraken, palavras pelo texto e treino HTR.

O site (Vercel) só enfileira tarefas na tabela `ai_jobs`. Este programa,
ligado no PC da administração, pega uma tarefa de cada vez, executa aqui e
grava o andamento na própria tarefa — o site lê e mostra o progresso.

Uso:  scripts\\start-ai-worker.cmd      (ou)
      .venv\\Scripts\\python.exe scripts\\ai_worker.py [--only segment|align|train]

Imagens remotas (DigitArq) são baixadas só durante a tarefa e descartadas.
Ctrl+C devolve a tarefa em andamento para a fila.
"""
from __future__ import annotations

import argparse
import os
import platform
import socket
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]
os.environ["AI_EXECUTION"] = "local"  # aqui o Kraken roda de verdade

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from app.backend.app.api import pages  # noqa: E402
from app.backend.app.core.supabase_client import get_supabase_client  # noqa: E402

POLL_SECONDS = 5
HEARTBEAT_SECONDS = 20


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def device_name() -> str:
    """O que o Kraken vai usar de fato (mesma escolha de segmentation.kraken.device)."""
    from segmentation.kraken import device

    chosen = device()
    if chosen and chosen.startswith("cuda"):
        try:
            import torch
            index = int(chosen.split(":")[1]) if ":" in chosen else 0
            return f"GPU {torch.cuda.get_device_name(index)}"
        except Exception:
            return f"GPU {chosen}"
    return f"CPU {platform.processor() or platform.machine()}"


class Worker:
    def __init__(self, kinds: list[str]):
        self.client = get_supabase_client()
        self.kinds = kinds
        self.id = f"{socket.gethostname()}-{os.getpid()}"
        self.device = device_name()
        self.job: dict | None = None
        self._last_progress = 0.0

    # --- presença -------------------------------------------------------
    def beat(self) -> None:
        self.client.rpc("save_list_owner", {"target": "ai_workers", "owner_key": None, "payload": {
            "id": self.id, "kinds": self.kinds, "device": self.device, "last_seen_at": now(),
        }}).execute()
        if self.job:
            self.update(heartbeat_at=now())

    def update(self, **fields) -> None:
        if self.job:
            self.client.table("ai_jobs").update(fields).eq("id", self.job["id"]).execute()

    def claim(self) -> dict | None:
        rows = self.client.rpc("claim_ai_job", {"p_worker": self.id, "p_kinds": self.kinds}).execute().data or []
        return rows[0] if rows else None

    # --- segmentação ----------------------------------------------------
    def on_progress(self, page_id: str, state: dict) -> None:
        if not self.job or str(self.job.get("page_id")) != page_id:
            return
        if time.monotonic() - self._last_progress < 2 and state.get("status") == "running":
            return
        self._last_progress = time.monotonic()
        label = pages._STAGE_LABELS.get(state.get("stage") or "", "")
        detail = state.get("detail") or label
        percent = state.get("percent")
        self.update(stage=state.get("stage"), percent=int(percent) if isinstance(percent, (int, float)) else None,
                    detail=(detail or "")[:500], heartbeat_at=now())

    def segment(self, job: dict) -> dict:
        page_id = str(job["page_id"])
        pages.progress_listener = self.on_progress
        if not pages._reserve_segment(page_id):
            raise RuntimeError("A página já está sendo processada neste PC.")
        result = pages._process_segment(page_id)
        keys = ("regions", "lines", "words", "areas_segmented", "refine", "record_proposals", "calibration")
        return {key: result.get(key) for key in keys if isinstance(result, dict) and key in result}

    # --- palavras pelo texto corrigido ----------------------------------
    def align_words(self, job: dict) -> dict:
        from app.backend.app.api import word_alignment

        def progress(detail: str, percent: int | None) -> None:
            self.update(stage="align", percent=percent, detail=detail[:500], heartbeat_at=now())

        return word_alignment.run_alignment(str(job["page_id"]), progress=progress)

    # --- treino ---------------------------------------------------------
    def train(self, job: dict) -> dict:
        params = job.get("params") or {}
        env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(ROOT), str(ROOT / "src")]),
               "PYTHONIOENCODING": "utf-8"}
        steps = [
            ("export", "Baixando as páginas e recortando as linhas",
             ["-m", "recognition.htr.training.export_supabase"]),
            ("prepare", "Separando treino, validação e teste", ["-m", "recognition.htr.training.prepare_dataset"]),
            ("train", "Treinando o modelo na GPU", ["-m", "recognition.htr.training.train",
                                                   "--epochs", str(params.get("epochs", 20)),
                                                   "--batch-size", str(params.get("batch_size", 8))]),
            # O leitor de letras aprende com as mesmas linhas corrigidas e
            # depois confere letra por letra as correções (retroalimentação).
            ("glyphs", "Treinando o leitor de letras", [str(ROOT / "scripts" / "glyph_reader.py"), "all"]),
        ]
        tail: deque[str] = deque(maxlen=12)
        for index, (stage, label, args) in enumerate(steps):
            self.update(stage=stage, percent=int(index * 100 / len(steps)), detail=label, heartbeat_at=now())
            process = subprocess.Popen([sys.executable, *args], cwd=ROOT, env=env, text=True,
                                       encoding="utf-8", errors="replace",
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            assert process.stdout is not None
            last = 0.0
            for line in process.stdout:
                print(line, end="")
                if line.strip():
                    tail.append(line.strip()[:300])
                if time.monotonic() - last > 10:
                    last = time.monotonic()
                    self.update(detail=f"{label} · {tail[-1] if tail else ''}"[:500], heartbeat_at=now())
            if process.wait() != 0:
                raise RuntimeError(f"Falhou em: {label}. " + " | ".join(list(tail)[-3:]))
        return {"log_tail": list(tail)}

    # --- laço -----------------------------------------------------------
    def run_one(self, job: dict) -> None:
        self.job = job
        what = {"segment_page": f"página {job['page_id']}",
                "align_words": f"palavras da página {job['page_id']}"}.get(job["kind"], f"treino do livro {job['document_id']}")
        print(f"\n▶ {what}")
        try:
            handler = {"segment_page": self.segment, "align_words": self.align_words}.get(job["kind"], self.train)
            result = handler(job)
            self.update(status="done", percent=100, stage="done", detail="Concluída", result=result,
                        finished_at=now(), heartbeat_at=now())
            print(f"✔ {what}")
        except KeyboardInterrupt:
            self.update(status="queued", worker_id=None, stage=None, percent=None,
                        detail="Devolvida à fila (PC desligado no meio)")
            raise
        except Exception as exc:
            message = str(getattr(exc, "detail", exc))[:1900]
            self.update(status="failed", error=message, detail="Falhou", finished_at=now())
            print(f"✖ {what}: {message}")
        finally:
            self.job = None
            pages.progress_listener = None

    def heartbeat_loop(self, stop: threading.Event) -> None:
        while not stop.wait(HEARTBEAT_SECONDS):
            try:
                self.beat()
            except Exception as exc:
                print(f"(sem contato com o Supabase: {exc})")

    def serve(self) -> None:
        print(f"Worker {self.id} · {self.device} · tarefas: {', '.join(self.kinds)}")
        print("Aguardando pedidos do site… (Ctrl+C para parar)")
        stop = threading.Event()
        threading.Thread(target=self.heartbeat_loop, args=(stop,), daemon=True).start()
        try:
            while True:
                self.beat()
                job = self.claim()
                if job:
                    self.run_one(job)
                else:
                    time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            print("\nWorker parado.")
        finally:
            stop.set()
            try:
                self.client.table("ai_workers").delete().eq("id", self.id).execute()
            except Exception:
                pass


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", choices=["segment", "align", "train"], help="aceitar só um tipo de tarefa")
    args = parser.parse_args()
    kinds = {"segment": ["segment_page"], "align": ["align_words"], "train": ["train"]}.get(
        args.only or "", ["segment_page", "align_words", "train"])
    Worker(kinds).serve()


if __name__ == "__main__":
    main()
