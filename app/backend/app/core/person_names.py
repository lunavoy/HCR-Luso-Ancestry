"""Leitura, composição e busca de nomes documentais."""
from __future__ import annotations

import re
from unicodedata import normalize, combining

NAME_TOKEN = re.compile(r"[^\W\d_]+(?:[-’'][^\W\d_]+)*[’'°.]*")
CONNECTOR_ABBREVIATIONS = {"d'": "de", "d’": "de"}
CONNECTORS = frozenset({"de", "da", "do", "das", "dos", "e"})


def spelling_key(value: str) -> str:
    return normalize("NFC", value.casefold())


def name_key(value: str) -> str:
    return "".join(char for char in normalize("NFD", value.casefold()) if not combining(char))


def name_tokens(value: str) -> list[str]:
    return NAME_TOKEN.findall(normalize("NFC", value))


def documented_name(value: str | None) -> str:
    # Na transcrição o sublinhado indica continuação da mesma palavra noutra linha.
    value = " ".join(normalize("NFC", value or "").split())
    return re.sub(r"(?<=[^\W\d_])_\s*(?=[^\W\d_])", "", value)


def primary_names(person: dict, appearances: list[dict]) -> tuple[str, list[str]]:
    def priority(entry: dict) -> tuple:
        baptism = entry.get("record_type") == "baptism" and entry.get("role") == "referred"
        return (not baptism, not entry.get("is_verified"), entry.get("record_id") or "", entry.get("mention_id") or "")

    names = [documented_name(entry.get("name_as_written")) for entry in sorted(appearances, key=priority)]
    override = documented_name(person.get("historical_name_override"))
    historical = override or next((name for name in names if name), documented_name(person.get("name")))
    alternate = [*names, person.get("married_name"), *(person.get("alternative_names") or [])]
    unique = {}
    for value in alternate:
        value = documented_name(value)
        if value and spelling_key(value) != spelling_key(historical):
            unique.setdefault(spelling_key(value), value)
    return historical, list(unique.values())


class NameCatalog:
    def __init__(self, rows: list[dict]):
        self.by_variant = {(row["name_kind"], row["variant_key"]): row for row in rows}
        self.by_standard = {}
        for row in rows:
            self.by_standard.setdefault((row["name_kind"], row["standard_key"]), row)

    def lookup(self, token: str, kind: str) -> dict | None:
        lookup_token = token.rstrip(".") if kind == "title" else token
        folded = name_key(lookup_token)
        return (self.by_variant.get((kind, spelling_key(lookup_token))) or self.by_variant.get((kind, folded))
                or self.by_standard.get((kind, folded)))

    def parts(self, name: str, saved: list[dict]) -> list[dict]:
        tokens = name_tokens(name)
        saved_kinds = [part["name_kind"] for part in saved] if [part["written"] for part in saved] == tokens else [None] * len(tokens)
        parts = []
        for position, (word, chosen) in enumerate(zip(tokens, saved_kinds)):
            if chosen:
                kind = chosen
            elif name_key(word) in CONNECTORS or word.casefold() in CONNECTOR_ABBREVIATIONS:
                kind = "connector"
            elif position == 0 and self.lookup(word, "title"):
                kind = "title"
            else:
                matches = [kind for kind in ("given", "surname") if self.lookup(word, kind)]
                kind = matches[0] if len(matches) == 1 else None
            variant = self.lookup(word, kind) if kind else None
            if kind == "connector" and word.casefold() in CONNECTOR_ABBREVIATIONS and not variant:
                variant = {"standard_name": CONNECTOR_ABBREVIATIONS[word.casefold()]}
            parts.append({"written": word, "name_kind": kind, "variant": variant})
        return parts

    def compose(self, name: str, parts: list[dict]) -> str:
        result, cursor = [], 0
        available = iter(parts)
        for match in NAME_TOKEN.finditer(name):
            part = next(available, {})
            word = match[0]
            value = (part.get("variant") or {}).get("standard_name", word)
            result.append(name[cursor:match.start()])
            result.append(value)
            cursor = match.end()
            if part.get("name_kind") == "title" and value.casefold() != word.casefold() and name[cursor:cursor + 1] == ".":
                cursor += 1
        result.append(name[cursor:])
        return "".join(result)


def infer_family_surname(parts: list[dict], father_parts: list[dict]) -> str | None:
    if (not parts or any(part["name_kind"] == "surname" for part in parts)
            or (len(parts) > 1 and any(part["name_kind"] is None for part in parts))):
        return None
    surname, connectors = [], []
    for part in father_parts:
        kind, word = part["name_kind"], part["written"]
        if kind == "connector":
            connectors.append(word)
        else:
            if kind == "surname":
                surname.extend([*connectors, word])
            connectors.clear()
    if surname:
        return " ".join(surname)
    if len(father_parts) > 1 and father_parts[-1]["name_kind"] is None:
        start = len(father_parts) - 1
        while start and father_parts[start - 1]["name_kind"] == "connector":
            start -= 1
        return " ".join(part["written"] for part in father_parts[start:])
    return None
