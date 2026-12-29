"""Rescoring pós-OCR: confronta tokens do Kraken com o léxico do domínio.

O Kraken propõe texto de linha; este módulo sugere a forma válida mais
próxima dentre os termos verificados/place/scribe. Não substitui revisão
humana — gera sugestões com score para auditoria.
"""
from __future__ import annotations

import re
import unicodedata

# Pesos por origem do termo — quanto maior, mais confiável a sugestão.
KIND_WEIGHT = {
    "verified_word": 1.00,
    "place": 0.97,
    "name": 0.95,
    "surname": 0.95,
    "scribe": 0.95,
    "manual": 0.90,
    "other": 0.85,
}

SUGGEST_MIN = 0.80   # abaixo disso nem sugere
AUTO_MIN = 0.92      # acima disso (token alterado) pode auto-aplicar
SHORT_TOKEN_MIN = 0.96  # tokens de 1-3 letras exigem quase certeza

_TOKEN_RE = re.compile(r"\S+")
_EDGE_PUNCT = " \t\"'“”‘’«»()[]{}.,;:!?¿¡-–—/\\|…"


def fold(text: str) -> str:
    """Minúsculas sem acento — base de comparação tolerante a grafia."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).lower()


def jaro_winkler(s1: str, s2: str) -> float:
    if s1 == s2:
        return 1.0
    len1, len2 = len(s1), len(s2)
    if not len1 or not len2:
        return 0.0
    match_dist = max(len1, len2) // 2 - 1
    if match_dist < 0:
        match_dist = 0
    s1_matches = [False] * len1
    s2_matches = [False] * len2
    matches = 0
    for i, c1 in enumerate(s1):
        start = max(0, i - match_dist)
        end = min(i + match_dist + 1, len2)
        for j in range(start, end):
            if not s2_matches[j] and c1 == s2[j]:
                s1_matches[i] = s2_matches[j] = True
                matches += 1
                break
    if not matches:
        return 0.0
    transpositions = 0
    k = 0
    for i in range(len1):
        if not s1_matches[i]:
            continue
        while not s2_matches[k]:
            k += 1
        if s1[i] != s2[k]:
            transpositions += 1
        k += 1
    jaro = (matches / len1 + matches / len2
            + (matches - transpositions / 2) / matches) / 3
    # Prefixo comum até 4 chars — favorece nomes com mesmo início.
    prefix = 0
    for a, b in zip(s1, s2):
        if a != b or prefix == 4:
            break
        prefix += 1
    return jaro + prefix * 0.1 * (1 - jaro)


def split_affixes(token: str) -> tuple[str, str, str]:
    """Separa pontuação das bordas: ('(' , 'palavra', ')' )."""
    lead = ""
    trail = ""
    core = token
    while core and core[0] in _EDGE_PUNCT:
        lead += core[0]
        core = core[1:]
    while core and core[-1] in _EDGE_PUNCT:
        trail = core[-1] + trail
        core = core[:-1]
    return lead, core, trail


def build_lexicon(rows: list[dict]) -> dict[str, dict]:
    """folded_term -> {display, weight} ficando com a melhor fonte por termo."""
    lexicon: dict[str, dict] = {}
    for row in rows:
        term = (row.get("term") or "").strip()
        if not term:
            continue
        key = fold(term)
        weight = KIND_WEIGHT.get(row.get("kind") or "other", 0.85)
        current = lexicon.get(key)
        if not current or weight > current["weight"]:
            lexicon[key] = {
                "display": (row.get("display_form") or term).strip(),
                "weight": weight,
            }
    return lexicon


def score_token(core: str, lexicon: dict[str, dict]) -> dict:
    """Melhor candidato do léxico para um token já sem pontuação."""
    folded = fold(core)
    exact = lexicon.get(folded)
    if exact:
        return {"suggestion": exact["display"], "score": 1.0, "method": "exact"}
    best_key, best = None, None
    for key, entry in lexicon.items():
        # Corta comparações absurdas — JW em strings muito diferentes
        # raramente passa do threshold mesmo.
        if abs(len(key) - len(folded)) > max(4, len(folded) // 2):
            continue
        score = jaro_winkler(folded, key) * entry["weight"]
        if best is None or score > best[0]:
            best_key, best = key, (score, entry)
    if best is None:
        return {"suggestion": None, "score": 0.0, "method": "none"}
    score, entry = best
    return {
        "suggestion": entry["display"],
        "score": round(score, 4),
        "method": "fuzzy",
    }


def match_case(suggestion: str, core: str) -> str:
    """Imita a caixa do token original na sugestão — o documento manda.

    'SARMENTO' -> 'SARMENTO' · 'Sarmento' -> 'Sarmento' · 'sarmento' -> 'sarmento'
    """
    if not suggestion:
        return suggestion
    if core.isupper():
        return suggestion.upper()
    if core[:1].isupper():
        return suggestion[:1].upper() + suggestion[1:]
    return suggestion.lower()


def rescore_text(text: str, lexicon: dict[str, dict]) -> dict:
    """Devolve texto sugerido + detalhe por token + flag de auto-aplicação."""
    tokens_out = []
    parts = []
    all_changed_high = True
    changed = False
    for raw in _TOKEN_RE.findall(text):
        lead, core, trail = split_affixes(raw)
        if not core:
            tokens_out.append({"orig": raw, "suggestion": None, "score": None})
            parts.append(raw)
            continue
        result = score_token(core, lexicon)
        raw_suggestion = result["suggestion"]
        suggestion = match_case(raw_suggestion, core) if raw_suggestion else None
        score = result["score"]
        # Auto-aplicação exige score alto; tokens curtos quase exatos.
        threshold = AUTO_MIN if len(fold(core)) > 3 else SHORT_TOKEN_MIN
        high = suggestion is not None and score >= threshold
        differs = suggestion is not None and fold(suggestion) != fold(core)
        if differs:
            changed = True
            all_changed_high = all_changed_high and high
        elif suggestion is None or score < SUGGEST_MIN:
            all_changed_high = False
        tokens_out.append({
            "orig": raw,
            "suggestion": suggestion if score >= SUGGEST_MIN else None,
            "score": score,
            "method": result["method"],
        })
        replacement = (suggestion if (differs and score >= SUGGEST_MIN) else core)
        parts.append(f"{lead}{replacement}{trail}")
    suggested = " ".join(parts)
    return {
        "suggested_text": suggested,
        "tokens": tokens_out,
        "changed": changed,
        "auto_apply": bool(changed and all_changed_high),
    }
