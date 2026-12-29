"""Repair zero-width word contours on a specified page without moving their centers."""
import sys

from app.backend.app.api import pages


def main(page_id: str) -> None:
    capture = pages._ensure_capture(pages._image(page_id))
    regions = pages._select_in("regions", "capture_id", [capture["id"]], "id")
    lines = pages._select_in("lines", "region_id", [row["id"] for row in regions], "id")
    words = pages._select_in("words", "line_id", [row["id"] for row in lines], "id,polygon")
    repaired = 0
    for word in words:
        points = word.get("polygon") or []
        if len(points) != 2:
            continue
        x = round((points[0][0] + points[1][0]) / 2)
        top, bottom = sorted((points[0][1], points[1][1]))
        if top == bottom:
            continue
        rectangle = [[x - 2, top], [x + 2, top], [x + 2, bottom], [x - 2, bottom]]
        result = pages._client().table("words").update({"polygon": rectangle}).eq(
            "id", word["id"]
        ).eq("polygon", points).execute()
        repaired += len(result.data or [])
    print(f"Repaired {repaired} of {sum(len(word.get('polygon') or []) == 2 for word in words)} contours")


if __name__ == "__main__":
    main(sys.argv[1])
