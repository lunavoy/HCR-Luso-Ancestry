"""Geometria documental normalizada; leitura humana nunca é uma predição HTR."""
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from shapely.geometry import Polygon


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Geometry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["rectangle", "polygon"] = "rectangle"
    points: list[Point] = Field(min_length=3, max_length=500)
    strokes: list[list[Point]] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def valid_shape(self):
        polygon = Polygon([(p.x, p.y) for p in self.points])
        if not polygon.is_valid or polygon.area < 1e-12:
            raise ValueError("Selecione um contorno simples, fechado e com área positiva.")
        if self.kind == "rectangle":
            if len(self.points) != 4 or abs(polygon.envelope.area - polygon.area) > 1e-12:
                raise ValueError("O retângulo precisa de quatro cantos alinhados aos eixos.")
        if any(len(path) < 2 or len(path) > 5000 for path in self.strokes):
            raise ValueError("Cada traço deve ter entre 2 e 5000 pontos.")
        return self


class PaleographicLabel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    character: str = Field(default="", max_length=64)
    reading: Literal["identified", "uncertain", "unknown"] = "unknown"
    category: Literal["letter", "diacritic", "abbreviation", "ligature", "symbol", "unknown"] = "unknown"
    variant: str = Field(default="", max_length=200)
    position: Literal["initial", "medial", "final", "isolated", "unknown"] = "unknown"
    legibility: Literal["good", "partial", "illegible", "unknown"] = "unknown"
    notes: str = Field(default="", max_length=10000)

    @model_validator(mode="after")
    def consistent_reading(self):
        self.character = self.character.strip()
        if self.reading == "identified" and not self.character:
            raise ValueError("Informe a leitura ou marque-a como incerta/desconhecida.")
        if self.reading == "unknown" and self.character:
            raise ValueError("Uma leitura desconhecida deve permanecer sem caractere atribuído.")
        return self

    def with_unicode(self):
        return {**self.model_dump(), "unicode": [f"U+{ord(char):04X}" for char in self.character]}


class AnnotationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_id: UUID
    word_id: UUID | None = None
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    geometry: Geometry
    label: PaleographicLabel


class AnnotationUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1)
    geometry: Geometry
    label: PaleographicLabel
    word_id: UUID | None = None


class RevisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1)
