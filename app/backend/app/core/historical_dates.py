"""Datas de referência com precisão declarada e limites explícitos."""
from calendar import monthrange
from datetime import date, time as clock_time, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class HistoricalDate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    anchor: date | None = None
    precision: Literal["day", "month", "year"] = "day"
    qualifier: Literal["on", "before", "after", "between", "about", "calculated", "broad"] = "on"
    end: date | None = None
    end_precision: Literal["day", "month", "year"] | None = None
    description: str | None = Field(None, min_length=1, max_length=300)
    day_part: Literal["dawn", "morning", "afternoon", "evening", "night"] | None = None
    time: clock_time | None = None
    time_end: clock_time | None = None
    time_precision: Literal["hour", "minute", "second"] | None = None
    time_approximate: bool = True

    @model_validator(mode="after")
    def check_bounds(self):
        if self.qualifier == "broad":
            if not self.description or not self.description.strip():
                raise ValueError("Descreva o período amplo.")
        elif self.anchor is None:
            raise ValueError("Informe a data de referência.")
        if (self.qualifier == "between") != bool(self.end) or (self.end_precision and not self.end):
            raise ValueError("Informe a data final apenas para um intervalo.")
        for anchor, precision in ((self.anchor, self.precision), (self.end, self.end_precision or self.precision)):
            if anchor and (precision == "year" and anchor.month != 1 or precision != "day" and anchor.day != 1):
                raise ValueError("Datas mensais e anuais usam o primeiro dia do período.")
        if self.end:
            precision = self.end_precision or self.precision
            latest = self.end
            if precision == "year":
                latest = latest.replace(month=12, day=31)
            elif precision == "month":
                latest = latest.replace(day=monthrange(latest.year, latest.month)[1])
            if self.anchor and latest < self.anchor:
                raise ValueError("O fim do intervalo deve ser posterior ou igual ao início.")
        if (self.day_part or self.time is not None) and self.exact_day is None:
            raise ValueError("Informe horário ou parte do dia apenas para uma data completa.")
        if self.day_part and self.time is not None:
            raise ValueError("Escolha uma parte do dia ou indique o horário.")
        if self.time is None and (self.time_end is not None or self.time_precision):
            raise ValueError("Informe primeiro o horário de início.")
        for reading in (self.time, self.time_end):
            if reading is None:
                continue
            if reading.tzinfo or reading.microsecond or not self.time_precision:
                raise ValueError("Informe um horário local e sua precisão.")
            if (self.time_precision == "hour" and reading.minute) or (self.time_precision != "second" and reading.second):
                raise ValueError("Preencha com zero as partes desconhecidas do horário.")
        if self.time_end is not None and self.time_end <= self.time:
            raise ValueError("O horário final deve ser posterior ao horário de início.")
        return self

    @property
    def exact_day(self) -> date | None:
        return self.anchor if self.qualifier == "on" and self.precision == "day" else None


def day_detail(value: str | None, approximate_time: str | None = None) -> dict | None:
    if not value:
        return None
    try:
        anchor = date.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    detail = HistoricalDate(anchor=anchor)
    if approximate_time:
        try:
            clock = clock_time.fromisoformat(approximate_time)
            detail = HistoricalDate(anchor=anchor, time=clock, time_precision="second" if clock.second else "minute")
        except ValueError:
            pass
    return detail.model_dump(mode="json", exclude_none=True)


def detail_from_parts(parts: dict | None) -> dict | None:
    if not parts or not parts.get("year"):
        return None
    precision = "day" if parts.get("day") else "month" if parts.get("month") else "year"
    if precision == "day" and not parts.get("month"):
        return None
    try:
        detail = HistoricalDate(
            anchor=date(parts["year"], parts.get("month") or 1, parts.get("day") or 1),
            precision=precision,
        )
        if detail.exact_day and parts.get("hour") is not None:
            detail = HistoricalDate(
                anchor=detail.anchor, time=clock_time(parts["hour"], parts.get("minute") or 0),
                time_precision="minute" if parts.get("minute") is not None else "hour",
            )
        return detail.model_dump(mode="json", exclude_none=True)
    except ValueError:
        return None


def exact_iso_day(detail: dict | None) -> str | None:
    if detail and detail.get("qualifier", "on") == "on" and detail.get("precision", "day") == "day":
        return detail.get("anchor")
    return None


def year_for_display(detail: dict | None) -> int | None:
    """Ano mais recente do intervalo ou ano de referência para a interface anual."""
    if not detail or not (detail.get("end") or detail.get("anchor")):
        return None
    point = date.fromisoformat(detail.get("end") or detail["anchor"])
    if detail.get("qualifier") == "before":
        return (point - timedelta(days=1)).year if point > date.min else None
    if detail.get("qualifier") == "after":
        precision = detail.get("precision", "day")
        if precision == "year" or (point.month == 12 and (precision == "month" or point.day == 31)):
            return point.year + 1 if point.year < date.max.year else None
    return point.year
