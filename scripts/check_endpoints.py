"""Varre os endpoints GET do backend com auth simulada e reporta erros 500.

Uso: .venv/Scripts/python.exe scripts/check_endpoints.py
"""
import sys
import traceback
import uuid
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app" / "backend"))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.core.auth import current_user, require_workspace_access  # noqa: E402

FAKE = SimpleNamespace(
    id=uuid.UUID("00000000-0000-4000-8000-000000000001"),
    email="devin@local",
    is_anonymous=False,
    app_metadata={"workspace_admin": True, "workspace_level": "vinho"},
    user_metadata={},
)

app.dependency_overrides[current_user] = lambda: FAKE
app.dependency_overrides[require_workspace_access] = lambda: None

IDS = {
    "page_id": "7005e3d8-aa07-414f-b252-82efd9e20eec",
    "document_id": "5a62fb93-317c-48a5-b3d7-5c86fe3b21cf",
    "person_id": "1b9a143a-16b9-5f20-94f7-b15f4fbe2bbf",
    "place_id": "00000000-0000-4000-8000-000000000000",
    "record_id": "00000000-0000-4000-8000-000000000000",
    "region_id": "00000000-0000-4000-8000-000000000000",
    "mission_id": "00000000-0000-4000-8000-000000000000",
    "glyph_id": "00000000-0000-4000-8000-000000000000",
    "line_id": "00000000-0000-4000-8000-000000000000",
    "mark_id": "00000000-0000-4000-8000-000000000000",
    "mention_id": "00000000-0000-4000-8000-000000000000",
    "hypothesis_id": "00000000-0000-4000-8000-000000000000",
    "user_id": "00000000-0000-4000-8000-000000000000",
    "item_id": "00000000-0000-4000-8000-000000000000",
    "collection_id": "00000000-0000-4000-8000-000000000000",
    "code": "000000",
}


def fill(path: str) -> str | None:
    out = path
    for name, value in IDS.items():
        out = out.replace("{" + name + "}", value)
    if "{" in out:
        return None
    return out


def main() -> int:
    spec = app.openapi()
    client = TestClient(app, raise_server_exceptions=False)
    failures = []
    tested = 0
    for path, operations in spec["paths"].items():
        if "get" not in operations:
            continue
        url = fill(path)
        if url is None:
            continue
        tested += 1
        try:
            resp = client.get(url)
        except Exception:
            failures.append((path, traceback.format_exc()))
            continue
        if resp.status_code >= 500:
            failures.append((path, f"HTTP {resp.status_code}: {resp.text[:300]}"))
    print(f"{tested} endpoints GET testados, {len(failures)} com erro\n")
    for path, detail in failures:
        print("=" * 80)
        print(path)
        print(detail[-3000:])
    return 0


if __name__ == "__main__":
    sys.exit(main())
