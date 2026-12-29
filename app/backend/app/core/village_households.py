"""Períodos de ocupação sustentados por evidência explícita de residência."""
from collections import defaultdict


def household_at(periods, year):
    return next((home for start, home in reversed(periods) if year is None or start is None or start <= year), None)


def verified_residence_periods(person_ids, evidence):
    """Deduz ocupação apenas de residências explícitas, nos anos cobertos pelas fontes."""
    by_person = defaultdict(list)
    places = {}
    for item in evidence:
        pid, start, end, place = (item[key] for key in ("person_id", "start_year", "end_year", "place_id"))
        if pid in person_ids and place and start is not None and end is not None and 0 < start <= end:
            home = item.get("household") or f"r:{pid}:{place}"
            places[home] = place
            by_person[pid].append((start, end, home))
    homes = {}
    for pid in person_ids:
        intervals = by_person[pid]
        periods = [(None, None)]
        for year in sorted({boundary for start, end, _ in intervals for boundary in (start, end + 1)}):
            current = {home for start, end, home in intervals if start <= year <= end}
            parish_ids = {places[home] for home in current}
            home = min(current, key=lambda key: (key.startswith("r:"), key)) if len(parish_ids) == 1 else None
            if home != periods[-1][1]:
                periods.append((year, home))
        homes[pid] = periods
    return homes, places
