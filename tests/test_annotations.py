import copy
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from database.annotations import pagexml_to_rows, rows_to_pagexml


def _xml(path: Path) -> None:
    path.write_text(
        """<PcGts xmlns="http://schema.primaresearch.org/PAGE/gts/pagecontent/2019-07-15">
  <Page imageFilename="F:\\\\archive\\\\page.jpg" imageWidth="300" imageHeight="200">
    <TextRegion id="r1"><Coords points="0,0 290,0 290,190 0,190"/>
      <TextLine id="l1"><Coords points="10,10 280,10 280,40 10,40"/>
        <Baseline points="10,35 280,35"/>
        <TextEquiv conf="0.9"><Unicode>texto</Unicode></TextEquiv>
      </TextLine>
    </TextRegion>
  </Page>
</PcGts>""",
        encoding="utf-8",
    )


def _all_rows(parsed):
    return parsed["regions"] + parsed["lines"] + parsed["words"]


def test_pagexml_rows_are_deterministic_and_preserve_original(tmp_path: Path):
    source = tmp_path / "page.xml"
    _xml(source)
    image_id = str(uuid.uuid4())
    first = pagexml_to_rows(source, image_id)
    second = pagexml_to_rows(source, image_id)
    assert [row["id"] for row in _all_rows(first)] == [row["id"] for row in _all_rows(second)]
    region = first["regions"][0]
    assert region["region_type"] == "unclassified"
    assert region["suggested_type"] == "MainZone"
    line = first["lines"][0]
    assert line["original_polygon"][0] == [10, 10]
    assert line["original_baseline"][0] == [10, 35]
    assert first["transcriptions"][0]["text"] == "texto"
    assert first["transcriptions"][0]["confidence"] == pytest.approx(0.9)


def test_export_roundtrip(tmp_path: Path):
    source = tmp_path / "page.xml"
    _xml(source)
    parsed = pagexml_to_rows(source, str(uuid.uuid4()))
    transcriptions = {row["line_id"]: row for row in parsed["transcriptions"]}
    xml = rows_to_pagexml(
        parsed["regions"], parsed["lines"], parsed["words"], transcriptions,
        image_filename="page.jpg", width=300, height=200)
    exported = ET.fromstring(xml)
    line = next(item for item in exported.iter() if item.tag.endswith("TextLine"))
    assert line.find("{*}Coords").get("points").startswith("10,10")
    assert line.find("{*}Baseline") is not None
    assert line.find("{*}TextEquiv/{*}Unicode").text == "texto"


def test_export_rejects_line_without_baseline(tmp_path: Path):
    source = tmp_path / "page.xml"
    _xml(source)
    parsed = pagexml_to_rows(source, str(uuid.uuid4()))
    parsed["lines"][0]["baseline"] = None
    with pytest.raises(ValueError, match="baseline"):
        rows_to_pagexml(
            parsed["regions"], parsed["lines"], parsed["words"], {},
            image_filename="page.jpg", width=300, height=200)


def test_draft_records_does_not_infer_units_from_vertical_gap():
    from database.annotations import draft_records

    region_id = str(uuid.uuid4())
    image_id = str(uuid.uuid4())

    def line(y, order):
        return {"id": str(uuid.uuid4()), "region_id": region_id,
                "polygon": [[0, y], [100, y], [100, y + 10], [0, y + 10]],
                "reading_order": order}

    # dois registros: linhas 0-30 coladas, salto grande, linhas 200-230
    lines = [line(0, 1), line(15, 2), line(30, 3), line(200, 4), line(215, 5)]
    records = draft_records(lines, image_id, record_type="baptism")
    assert records == []
    assert draft_records([], image_id) == []
