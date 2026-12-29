"""Fila de IA: o site enfileira, o PC executa; o andamento volta pela fila."""
from datetime import datetime, timedelta, timezone

from app.backend.app.core import ai_queue
from app.backend.app.core.training_sources import has_image_source


class _Query:
    def __init__(self, rows):
        self.rows = rows

    def __getattr__(self, name):
        return lambda *args, **kwargs: self

    def execute(self):
        return type("R", (), {"data": self.rows, "count": len(self.rows)})()


class _Client:
    def __init__(self, rows):
        self.rows = rows

    def table(self, name):
        return _Query(self.rows)


def test_queue_mode_follows_environment(monkeypatch):
    monkeypatch.setenv("AI_EXECUTION", "queue")
    assert ai_queue.use_queue()
    monkeypatch.setenv("AI_EXECUTION", "local")
    assert not ai_queue.use_queue()
    monkeypatch.delenv("AI_EXECUTION")
    monkeypatch.setenv("VERCEL", "1")
    assert ai_queue.use_queue()


def test_progress_maps_queue_states():
    now = datetime.now(timezone.utc)
    queued = {"status": "queued", "created_at": now.isoformat(), "detail": "Na fila"}
    assert ai_queue.segment_progress_from_queue(_Client([queued]), "p")["status"] == "running"
    done = {"status": "done", "created_at": now.isoformat(), "finished_at": now.isoformat()}
    assert ai_queue.segment_progress_from_queue(_Client([done]), "p")["status"] == "done"
    failed = {**done, "status": "failed", "error": "sem Kraken"}
    assert ai_queue.segment_progress_from_queue(_Client([failed]), "p")["error"] == "sem Kraken"
    old = {**done, "finished_at": (now - timedelta(hours=1)).isoformat()}
    assert ai_queue.segment_progress_from_queue(_Client([old]), "p") is None
    assert ai_queue.segment_progress_from_queue(_Client([]), "p") is None


def test_training_accepts_remote_pages_with_hash():
    assert has_image_source({"storage_bucket": "pages", "storage_path": "a.jpg"})
    assert has_image_source({"source_url": "https://digitarq.arquivos.pt/x.jpg", "sha256": "a" * 64})
    assert not has_image_source({"source_url": "https://digitarq.arquivos.pt/x.jpg"})
    assert not has_image_source({"source_url": "https://exemplo.com/x.jpg", "sha256": "a" * 64})
