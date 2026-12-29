"""Perícia: exame do documento físico, independente da segmentação.

A Perícia descreve o suporte (folha, face, conservação, validade, detalhes
técnicos) e marca características físicas com polígonos próprios. Essas
marcas nunca são áreas de texto, não recebem linhas nem vínculo a registros.
"""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Side = Literal["unknown", "recto", "verso"]
LeafKind = Literal[
    "unknown", "leaf", "cover", "inner_cover", "back_cover", "flyleaf", "title_page",
    "annotation", "loose", "insert", "blank", "other",
]
FaceContent = Literal["unknown", "written", "blank"]
FacePosition = Literal["single", "left", "right"]
Layout = Literal["unknown", "single_face", "spread", "partial", "detail"]
MarkKind = Literal[
    "tear", "hole", "stain", "water_damage", "foxing", "ink_corrosion", "fading",
    "bleed_through", "erasure", "fold", "gutter", "margin", "page_surface", "ruling",
    "watermark", "insect_damage", "mold", "repair", "adhesive", "damage",
    "digitization_artifact", "other",
]
Severity = Literal["unknown", "light", "moderate", "severe"]

# Códigos que existiram como tipos de área antes da Perícia (migração 047).
# A segmentação os recusa para que observações físicas não voltem a ser áreas.
LEGACY_PHYSICAL_REGION_TYPES = frozenset({
    "damage", "stain", "erasure", "tear", "hole", "margin", "gutter",
    "page_surface", "bleed_through", "digitization_artifact", "ruling",
    "DamageZone", "DigitizationArtefactZone",
})


class Face(BaseModel):
    model_config = ConfigDict(extra="forbid")
    position: FacePosition = "single"
    side: Side = "unknown"
    leaf_kind: LeafKind = "unknown"
    content: FaceContent = "unknown"


class ExaminationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int | None = Field(default=None, ge=1)
    layout: Layout = "unknown"
    faces: list[Face] = Field(default_factory=lambda: [Face()], max_length=2)
    support_material: Literal["unknown", "paper", "parchment", "card", "other"] = "unknown"
    conservation: Literal["unknown", "good", "fair", "poor", "critical"] = "unknown"
    legibility_impact: Literal["unknown", "none", "partial", "severe"] = "unknown"
    authenticity: Literal["unverified", "original", "certified_copy", "copy", "reproduction", "doubtful"] = "unverified"
    digitization_quality: Literal["unknown", "good", "acceptable", "poor"] = "unknown"
    support_notes: str = Field(default="", max_length=4000)
    condition_notes: str = Field(default="", max_length=4000)
    margin_notes: str = Field(default="", max_length=4000)
    technical_notes: str = Field(default="", max_length=4000)
    validity_notes: str = Field(default="", max_length=4000)

    @model_validator(mode="after")
    def faces_match_layout(self):
        positions = [face.position for face in self.faces]
        expected = ["left", "right"] if self.layout == "spread" else ["single"]
        if positions != expected:
            raise ValueError("As faces descritas não correspondem ao que a imagem mostra.")
        return self


class RevisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1)


Point = tuple[float, float]


class MarkIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: MarkKind
    severity: Severity = "unknown"
    affects_text: bool = False
    polygon: list[Point] = Field(min_length=3, max_length=2000)
    notes: str = Field(default="", max_length=4000)

    @field_validator("polygon")
    @classmethod
    def non_negative(cls, value: list[Point]) -> list[Point]:
        if any(x < 0 or y < 0 for x, y in value):
            raise ValueError("Coordenadas fora da imagem.")
        return value


class MarkPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: MarkKind | None = None
    severity: Severity | None = None
    affects_text: bool | None = None
    polygon: list[Point] | None = Field(default=None, min_length=3, max_length=2000)
    notes: str | None = Field(default=None, max_length=4000)
