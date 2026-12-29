"""Entrada da API na Vercel: expõe o FastAPI de app/backend como função Python.

A Vercel encaminha /api/* para cá (vercel.json). O Kraken e o treino não rodam
aqui; ficam no worker local com GPU.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT / "app" / "backend", ROOT / "src"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from app.main import app  # noqa: E402,F401
