"""Live, disposable persistence check. Only UUIDs created here are mutated.

Run with the project's venv. Creates an isolated QA book, exercises the same
API save handlers, verifies the DB and audit log, then removes all QA rows.
No image object is uploaded, downloaded or deleted.
"""
import hashlib
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.backend.app.api import pages
from fastapi import Response


def uid():
    return str(uuid4())


client = pages._client()
operator = SimpleNamespace(id=uid())  # isolated test attribution, no real user's credit
book_id = uid()
page_ids = []
created_book = False
try:
    collection = client.table("collections").select("id,book_type").limit(1).execute().data[0]
    client.table("documents").insert({
        "id": book_id, "collection_id": collection["id"],
        "title": f"[QA temporária] exclusão {book_id}",
        "metadata": {"record_type": collection.get("book_type") or "batismo", "notes": "Disposable annotation persistence check"},
    }).execute()
    created_book = True
    for number, source in enumerate(("browser", "storage", "remote"), 1):
        pid = uid()
        page_ids.append(pid)
        client.table("images").insert({
            "id": pid, "document_id": book_id, "digital_order": number,
            "original_filename": f"qa-{source}-{pid}.png", "storage_bucket": "pages",
            "storage_path": f"qa/{pid}.png" if source == "storage" else None,
            "source_url": f"https://example.invalid/qa/{pid}.png" if source == "remote" else None,
            "provider": "digitarq" if source == "remote" else "upload",
            "width_px": 100, "height_px": 100,
            "sha256": hashlib.sha256(pid.encode()).hexdigest(), "status": "imported",
        }).execute()
        pages._ensure_capture(pages._image(pid))
        root, child, line, word, unit = (uid() for _ in range(5))
        polygon = [[0, 0], [100, 0], [100, 50], [0, 50]]
        initial = [
            pages.AnnotationIn(id=root, type="region", polygon=polygon, region_type="unclassified"),
            pages.AnnotationIn(id=child, type="region", parent_id=root, polygon=polygon, region_type="marginal_note"),
            pages.AnnotationIn(id=line, type="line", parent_id=root, polygon=polygon, baseline=[[0, 40], [100, 40]], reading_order=1),
            pages.AnnotationIn(id=word, type="word", parent_id=line, polygon=polygon, predicted_text="Exemplo", reading_order=1),
            pages.AnnotationIn(id=unit, type="record", record_type="baptism", polygon=polygon, region_type="main_text"),
        ]
        revision = pages.annotation_version(pages.list_annotations(pid))
        response = Response()
        saved = pages.save_annotations(pid, initial, operator, response, revision)
        assert response.headers["etag"] == pages.annotation_version(saved)
        # Remove both an ordinary region and a region linked to a documentary
        # unit. Preserve children/lines/words exactly as the editor does.
        deleted = {root, unit}
        remaining = [pages.AnnotationIn.model_validate({
            **row, "parent_id": None if row.get("parent_id") in deleted else row.get("parent_id"),
        }) for row in saved if row["id"] not in deleted]
        response = Response()
        result = pages.save_annotations(pid, remaining, operator, response, pages.annotation_version(saved))
        fresh = pages.list_annotations(pid)
        ids = {r["id"] for r in fresh}
        assert not deleted & ids
        assert {child, line, word} <= ids
        assert not client.table("regions").select("id").in_("id", list(deleted)).execute().data
        history = client.table("workspace_changes").select("changes").eq("page_id", pid).execute().data
        logged = {d["id"] for h in history for d in h["changes"] if d.get("before") and d.get("after") is None}
        assert deleted <= logged, "deletion missing from persistent audit log"
        assert pages.annotation_version(result) == pages.annotation_version(fresh)
        assert not client.table("line_validation_events").select("id").eq("page_id", pid).execute().data
        print(f"PASS {source}: deleted polygons absent in DB and reread; audit saved; children, line and word preserved", flush=True)
finally:
    # Strictly scoped cleanup: never touch source books, image objects or users.
    if page_ids:
        client.table("workspace_changes").delete().in_("page_id", page_ids).execute()
    if created_book:
        client.table("documents").delete().eq("id", book_id).execute()
    assert not client.table("documents").select("id").eq("id", book_id).execute().data
    print("QA cleanup verified", flush=True)
