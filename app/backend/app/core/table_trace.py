"""Inventário por requisição. Nunca inclui parâmetros, tokens ou linhas."""
from contextvars import ContextVar
from dataclasses import dataclass, field
import re


@dataclass
class TableTrace:
    admin: bool = False
    names: set[str] = field(default_factory=set)


trace = ContextVar[TableTrace | None]("table_trace", default=None)


def observe_rest(response):
    if not response.is_success:
        return
    request = response.request
    current = trace.get()
    if not current or not current.admin:
        return
    match = re.fullmatch(r"/rest/v1/(rpc/)?([a-zA-Z_][a-zA-Z_0-9]*)/?", request.url.path)
    if match:
        rpc, name = match.groups()
        current.names.add(("rpc:" if rpc else "") + name)
        if rpc and name in {"family_graph", "family_save"}:
            current.names.add("family_people")
            if name == "family_graph":
                current.names.add("places")


async def trace_tables(request, call_next):
    current = TableTrace()
    token = trace.set(current)
    try:
        response = await call_next(request)
        if current.admin and current.names:
            response.headers["X-Workspace-Tables"] = ",".join(sorted(current.names))
            response.headers["Cache-Control"] = "private, no-store"
        return response
    finally:
        trace.reset(token)
