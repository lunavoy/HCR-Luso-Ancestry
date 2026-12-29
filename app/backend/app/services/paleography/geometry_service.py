import math

from shapely.geometry import Polygon, box

from ...schemas.paleography import Geometry


def pixel_bounds(geometry: Geometry, width: int, height: int) -> tuple[int, int, int, int]:
    """Floor/ceil preserves every selected source pixel, independent of zoom."""
    return (max(0, math.floor(min(p.x for p in geometry.points) * width)),
            max(0, math.floor(min(p.y for p in geometry.points) * height)),
            min(width, math.ceil(max(p.x for p in geometry.points) * width)),
            min(height, math.ceil(max(p.y for p in geometry.points) * height)))


def check_line_overlap(geometry: Geometry, line_polygon: list, width: int, height: int):
    shape = Polygon([(p.x * width, p.y * height) for p in geometry.points])
    line = Polygon(line_polygon)
    # Interseção permite ascendentes/diacríticos fora do contorno da linha.
    if not line.is_valid or shape.intersection(line).area <= 0:
        raise ValueError("O caractere deve intersectar a linha de origem selecionada.")
    if shape.intersection(box(0, 0, width, height)).area <= 0:
        raise ValueError("Seleção fora da imagem original.")
