"""Copia as candidaturas do SQLite local para public.training_interest.

Rodar uma vez, depois de aplicar 052_training_interest.sql:
    .venv\\Scripts\\python.exe scripts\\migrate_training_interest.py
Não sobrescreve candidaturas já existentes no Supabase.
"""
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "app" / "backend"))

from app.core.supabase_client import get_supabase_client  # noqa: E402

SOURCE = ROOT / "data" / "training-interest.sqlite3"


def main() -> None:
    if not SOURCE.is_file():
        print("Nenhum SQLite local encontrado; nada a copiar.")
        return
    with sqlite3.connect(SOURCE) as db:
        db.row_factory = sqlite3.Row
        columns = {row[1] for row in db.execute("PRAGMA table_info(training_interest)")}
        rows = [dict(row) for row in db.execute("SELECT * FROM training_interest")]
    client = get_supabase_client()
    existing = {row["email"] for row in client.table("training_interest").select("email").execute().data or []}
    copied = 0
    for row in rows:
        email = row["email"].lower()
        if email in existing:
            continue
        client.table("training_interest").insert({
            "email": email, "name": row["name"], "experience": row.get("experience") or "",
            "submitted_at": row["submitted_at"],
            "consented_at": row.get("consented_at") if "consented_at" in columns else None,
        }).execute()
        copied += 1
    total = len(client.table("training_interest").select("email").execute().data or [])
    print(f"{copied} candidatura(s) copiada(s); {total} no Supabase. O SQLite local foi mantido.")


if __name__ == "__main__":
    main()
