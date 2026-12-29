"""Reconhecimento por evidências atribuídas e decisões já gravadas no acervo."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from math import fsum

from . import calibration

SPECIALTIES = {
    "transcription": "Transcrição documental",
    "review": "Revisão e precisão documental",
    "paleography": "Paleografia",
    "genealogy": "Genealogia e relações familiares",
    "social-history": "Relações sociais e contexto histórico",
    "historical-geography": "Geografia histórica",
    "historical-research": "Pesquisa histórica",
    "community": "Colaboração comunitária",
    "baptisms": "Registros de batismo",
    "marriages": "Registros de casamento",
    "deaths": "Registros de óbito",
}

METRICS = {
    "confirmedLines": "Linhas confirmadas",
    "acceptedCorrections": "Correções aceitas",
    "approvedReviews": "Revisões aprovadas",
    "lineValidations": "Validações de linha",
    "validatedRecords": "Registros completos validados",
    "baptisms": "Batismos validados",
    "marriages": "Casamentos validados",
    "deaths": "Óbitos validados",
    "familyRelations": "Relações familiares validadas",
    "reconstructedFamilies": "Filiações reconstruídas",
    "socialRelations": "Relações sociais validadas",
    "placeRelations": "Relações entre pessoas e lugares",
    "documentaryRelations": "Relações documentais validadas",
    "paleography": "Leituras paleográficas validadas",
    "historicalPlaces": "Localidades históricas identificadas",
    "historicalNames": "Topônimos históricos validados",
    "parishCorrespondences": "Correspondências entre freguesias",
    "historicalPerimeters": "Perímetros históricos validados",
    "helpfulAnswers": "Respostas aceitas na comunidade",
    "firstBooks": "Livros com primeira linha confirmada",
    "firstCollections": "Coleções com primeira linha confirmada",
    "firstParishes": "Freguesias com primeira linha confirmada",
}


def specialty_views(counts: dict[str, int], primary: str | None) -> list[dict]:
    return [{"key": key, "label": label, "evidenceCount": counts[key], "primary": key == primary}
            for key, label in SPECIALTIES.items() if counts.get(key, 0) > 0]


def metric_views(counts: dict[str, int]) -> list[dict]:
    return [{"key": key, "label": label, "count": counts.get(key, 0)} for key, label in METRICS.items()]


def _observed_at(sample: dict) -> datetime:
    return datetime.fromisoformat(sample["assessed_at"].replace("Z", "+00:00"))


def scored_samples(observations: list[dict]) -> list[dict]:
    samples = []
    for row in observations:
        if row["accuracy"] is None:
            reference = calibration.normalize(row["reviewed_text"])
            reading = calibration.normalize(row["submitted_text"])
            score = 1.0 if reference == reading else calibration.compare(reference, reading)["accuracy"]
        else:
            score = float(row["accuracy"])
        samples.append({"rate": score, "category": row["category"], "at": _observed_at(row)})
    return sorted(samples, key=lambda item: item["at"])


def _rate(values: list[float]) -> float | None:
    return round(fsum(values) / len(values), 4) if values else None


def accuracy_view(samples: list[dict]) -> dict:
    months: dict[str, list[float]] = defaultdict(list)
    categories: dict[str, list[float]] = defaultdict(list)
    for sample in samples:
        months[sample["at"].date().isoformat()[:7]].append(sample["rate"])
        categories[sample["category"]].append(sample["rate"])
    return {
        "rate": _rate([sample["rate"] for sample in samples]), "samples": len(samples),
        "from": samples[0]["at"].date().isoformat() if samples else None,
        "to": samples[-1]["at"].date().isoformat() if samples else None,
        "method": "Média do acerto por caractere, com uma observação por linha e gabarito da administração.",
        "series": [{"month": key, "rate": _rate(values), "samples": len(values)} for key, values in months.items()][-12:],
        "categories": [{"key": key, "rate": _rate(values), "samples": len(values)} for key, values in sorted(categories.items())],
    }


def precision_progress(rule: dict, samples: list[dict]) -> tuple[float, str | None]:
    """Série cumulativa por tipo, com período e amostra mínimos antes de conceder."""
    categories: dict[str, list[dict]] = defaultdict(list)
    for sample in samples:
        if sample["category"] != "unclassified":
            categories[sample["category"]].append(sample)
    reached = []
    current = 0.0
    for rows in categories.values():
        first: date = rows[0]["at"].date()
        cumulative = 0.0
        for n, row in enumerate(rows, start=1):
            cumulative += row["rate"]
            days = (row["at"].date() - first).days + 1
            if n >= rule["minimum_samples"] and days >= rule["minimum_days"]:
                rate = cumulative / n * 10000
                if rate >= rule["target"] - 1e-8:
                    reached.append(row["at"])
                    break
        if len(rows) >= rule["minimum_samples"] and (rows[-1]["at"].date() - first).days + 1 >= rule["minimum_days"]:
            current = max(current, fsum(row["rate"] for row in rows) / len(rows) * 100)
    return round(current, 2), min(reached).isoformat() if reached else None


def achievement_views(rules: list[dict], samples: list[dict], featured: list[str]) -> list[dict]:
    views = {}
    prerequisites = {}
    for rule in rules:
        current, target, earned, description = rule["current"], rule["target"], rule["earnedAt"], rule["description"]
        if rule["metric"] == "accuracy":
            current, earned = precision_progress(rule, samples)
            target /= 100
            description += f" Mínimo de {rule['minimum_samples']} linhas durante {rule['minimum_days']} dias na mesma categoria."
        views[rule["key"]] = {
            "key": rule["key"], "family": rule["family"], "title": rule["title"], "description": description,
            "current": current, "target": target, "unit": rule["unit"], "earnedAt": earned,
        }
        if rule.get("prerequisite_key"):
            prerequisites[rule["key"]] = rule["prerequisite_key"]

    def earned_date(key: str, seen: frozenset[str] = frozenset()) -> str | None:
        earned = views[key]["earnedAt"]
        previous = prerequisites.get(key)
        if not previous:
            return earned
        if not earned or previous in seen or previous not in views:
            return None
        previous_date = earned_date(previous, seen | {key})
        return max(earned, previous_date) if previous_date else None

    for key, view in views.items():
        previous = prerequisites.get(key)
        view["prerequisitePending"] = bool(previous and (previous not in views or not earned_date(previous)))
        view["earnedAt"] = earned_date(key)
        view["featured"] = bool(view["earnedAt"] and key in featured)
    return list(views.values())


def next_milestones(achievements: list[dict]) -> list[dict]:
    next_in_family = {}
    for item in sorted(achievements, key=lambda a: (a["target"], a["key"])):
        if not item["earnedAt"] and not item.get("prerequisitePending"):
            next_in_family.setdefault(item["family"], item)
    return sorted(next_in_family.values(), key=lambda item: (item["family"] != "transcricao", item["current"] == 0, item["family"]))
