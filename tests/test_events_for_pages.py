"""events_for_pages: paginação por chave, recorte dos eventos e RPC da migration 063."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from postgrest.exceptions import APIError

from app.backend.app.core import contribution_rules as rules

PAGE_A, PAGE_B, OTHER_PAGE = "page-a", "page-b", "page-other"
ALICE, BOB = "alice", "bob"


def change_rows(count=2000):
    """Linhas como as do editor: eventos de segmentação misturados com alterações cruas."""
    rows = []
    for index in range(1, count + 1):
        changes = [{"id": f"raw-{index}", "before": {"polygon": [[0, 0]] * 50}, "after": {"polygon": [[1, 1]] * 50}}]
        if index % 7:
            changes.append({"kind": "segmentation", "event": "geometry", "action": "adjust", "stage": "lines",
                            "id": f"line-{index}", "before": {"x": 1}, "after": {"x": 2},
                            "geometry_before": {"polygon": [[0, 0]]}, "geometry_after": {"polygon": [[1, 1]]}})
        if index % 5 == 0:
            changes.append({"kind": "reading", "event": "line", "line_id": f"line-{index}"})
        rows.append({"id": index * 3, "user_id": ALICE if index % 2 else BOB,
                     "page_id": (PAGE_A, PAGE_B, OTHER_PAGE)[index % 3],
                     "created_at": f"2026-12-04T00:00:{index % 60:02d}Z", "changes": changes})
    return rows


class RestQuery:
    """PostgREST mínimo; registra cada pedido para conferir a paginação."""

    def __init__(self, rows, log):
        self.rows, self.log, self.filters, self.bounds, self.orders = rows, log, [], None, []
        self.after = None

    def select(self, *_):
        return self

    def in_(self, key, values):
        self.filters.append(lambda r: r.get(key) in values)
        return self

    def eq(self, key, value):
        self.filters.append(lambda r: r.get(key) == value)
        return self

    def gt(self, key, value):
        self.after = value
        self.filters.append(lambda r: r.get(key) > value)
        return self

    def contains(self, key, value):
        import json
        needles = json.loads(value) if isinstance(value, str) else value
        self.filters.append(lambda r: any(all(item.get(k) == v for k, v in needle.items())
                                          for item in r.get(key) or [] for needle in needles))
        return self

    def order(self, key, desc=False):
        self.orders.append((key, desc))
        return self

    def range(self, start, end):
        self.bounds = (start, end)
        return self

    def execute(self):
        result = [r for r in self.rows if all(test(r) for test in self.filters)]
        for key, desc in reversed(self.orders):
            result.sort(key=lambda r: r[key], reverse=desc)
        start, end = self.bounds
        self.log.append({"after": self.after, "range": self.bounds})
        return SimpleNamespace(data=deepcopy(result[start:end + 1]))


def rest_client(rows, log):
    return SimpleNamespace(table=lambda name: RestQuery(rows, log))


def rpc_workspace_events(rows, calls):
    """Mesma semântica de public.workspace_events (supabase/migrations/063)."""
    def rpc(name, params):
        assert name == "workspace_events"
        calls.append(deepcopy(params))
        kind, after, limit = params["p_kind"], params["p_after_id"], params["p_limit"]
        selected = []
        for row in sorted(rows, key=lambda r: r["id"]):
            events = [{k: v for k, v in e.items() if k not in ("before", "after", "geometry_before")}
                      for e in row["changes"] if e.get("kind") == kind]
            if (row["page_id"] in params["p_page_ids"] and events and row["id"] > after
                    and (params["p_user_id"] is None or row["user_id"] == params["p_user_id"])):
                selected.append({**{k: row[k] for k in ("id", "user_id", "page_id", "created_at")}, "changes": events})
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=selected[:limit]))
    return rpc


def expected(rows, pages, kind, user=None):
    return [(row["id"], e["id"] if "id" in e else e.get("line_id")) for row in rows
            for e in row["changes"] if e.get("kind") == kind and row["page_id"] in pages
            and (user is None or row["user_id"] == user)]


@pytest.fixture(autouse=True)
def fresh_rpc_state(monkeypatch):
    monkeypatch.setattr(rules, "_rpc_missing_at", None)


def test_rest_pages_by_key_without_offset_and_drops_heavy_keys():
    rows, log = change_rows(), []
    events = rules.events_for_pages(rest_client(rows, log), [PAGE_A, PAGE_B, PAGE_A, None], "segmentation")

    want = expected(rows, {PAGE_A, PAGE_B}, "segmentation")
    assert len(want) > 2 * rules.EVENTS_PAGE  # obriga a mais de duas páginas
    assert [(e["order"], e["id"]) for e in events] == want
    # Keyset: toda página começa em 0 e avança pelo último id recebido.
    assert all(call["range"] == (0, rules.EVENTS_PAGE - 1) for call in log)
    assert log[0]["after"] is None and all(call["after"] is not None for call in log[1:])
    assert [call["after"] for call in log[1:]] == sorted(call["after"] for call in log[1:])
    assert all(not (rules.HEAVY_EVENT_KEYS & event.keys()) for event in events)
    assert events[0]["geometry_after"] == {"polygon": [[1, 1]]}
    assert {"actor", "at", "pageId", "order"} <= events[0].keys()


def test_rest_keeps_user_filter_and_kind():
    rows, log = change_rows(), []
    events = rules.events_for_pages(rest_client(rows, log), [PAGE_A, PAGE_B, OTHER_PAGE], "reading", BOB)
    assert [(e["order"], e["line_id"]) for e in events] == expected(rows, {PAGE_A, PAGE_B, OTHER_PAGE}, "reading", BOB)
    assert {e["actor"] for e in events} == {BOB}


def test_rpc_sends_every_page_at_once_and_pages_by_key():
    rows, calls = change_rows(), []
    page_ids = [PAGE_A, PAGE_B] + [f"empty-{i}" for i in range(250)]
    client = SimpleNamespace(rpc=rpc_workspace_events(rows, calls),
                             table=lambda _: pytest.fail("com a RPC a tabela não deve ser lida"))
    events = rules.events_for_pages(client, page_ids, "segmentation")

    assert [(e["order"], e["id"]) for e in events] == expected(rows, {PAGE_A, PAGE_B}, "segmentation")
    assert len(calls) == 3 and all(len(call["p_page_ids"]) == len(set(page_ids)) for call in calls)
    assert calls[0]["p_after_id"] == 0 and calls[1]["p_after_id"] < calls[2]["p_after_id"]
    assert all(call["p_limit"] == rules.EVENTS_PAGE and call["p_user_id"] is None for call in calls)


def test_missing_rpc_falls_back_to_table_and_waits_before_retrying():
    rows, log, attempts = change_rows(40), [], []

    def missing(name, params):
        attempts.append(name)
        raise APIError({"code": "PGRST202", "message": "Could not find the function", "details": "", "hint": ""})

    client = SimpleNamespace(rpc=missing, table=lambda _: RestQuery(rows, log))
    first = rules.events_for_pages(client, [PAGE_A], "segmentation", ALICE)
    second = rules.events_for_pages(client, [PAGE_A], "segmentation", ALICE)

    assert first == second and [(e["order"], e["id"]) for e in first] == expected(rows, {PAGE_A}, "segmentation", ALICE)
    assert attempts == ["workspace_events"]  # a segunda chamada não insiste na RPC
    assert len(log) == 2


def test_other_database_errors_are_not_hidden():
    def timeout(name, params):
        raise APIError({"code": "57014", "message": "canceling statement due to statement timeout", "details": "", "hint": ""})

    client = SimpleNamespace(rpc=timeout, table=lambda _: pytest.fail("timeout não é falta de migração"))
    with pytest.raises(APIError):
        rules.events_for_pages(client, [PAGE_A], "segmentation")


def test_book_segmentation_timeout_retries_with_direct_query():
    rows, log = change_rows(40), []

    def timeout(_name, _params):
        raise APIError({"code": "57014", "message": "statement timeout"})

    client = SimpleNamespace(rpc=timeout, table=lambda _: RestQuery(rows, log))
    events = rules.events_for_pages(client, [PAGE_A, PAGE_B], "segmentation", ALICE)
    assert [(e["order"], e["id"]) for e in events] == expected(rows, {PAGE_A, PAGE_B}, "segmentation", ALICE)
    assert log


def test_no_pages_makes_no_request():
    client = SimpleNamespace(rpc=lambda *_: pytest.fail("sem páginas"), table=lambda _: pytest.fail("sem páginas"))
    assert rules.events_for_pages(client, [None, ""], "segmentation") == []
