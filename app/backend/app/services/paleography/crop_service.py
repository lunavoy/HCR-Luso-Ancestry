import hashlib
import io

import cv2
import numpy as np
from PIL import Image

from ...schemas.paleography import Geometry
from .geometry_service import pixel_bounds


def extract_crops(content: bytes, geometry: Geometry, width: int, height: int, digest: str) -> list[dict]:
    if hashlib.sha256(content).hexdigest() != digest:
        raise ValueError("O SHA-256 não corresponde à imagem original da anotação.")
    with Image.open(io.BytesIO(content)) as image:
        if image.size != (width, height):
            raise ValueError("Dimensões diferentes da imagem documental; coordenadas preservadas.")
        original = np.array(image.convert("RGB"))
    left, top, right, bottom = pixel_bounds(geometry, width, height)
    if right <= left or bottom <= top or (right-left) * (bottom-top) > 16_000_000:
        raise ValueError("Recorte vazio ou excessivamente grande (limite de 16 milhões de pixels).")
    rgb = original[top:bottom, left:right].copy()
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    contrast = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
    mask = np.full(gray.shape, 255, dtype=np.uint8)
    if geometry.kind == "polygon":
        mask.fill(0)
        points = np.array([[round(p.x * width - left), round(p.y * height - top)]
                           for p in geometry.points], dtype=np.int32)
        cv2.fillPoly(mask, [points], 255)
    # Original é um recorte retangular sem retoques. Máscara separada preserva a evidência.
    variants = {"original": cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), "grayscale": gray,
                "contrast": contrast, "binarized": binary, "mask": mask}
    result = []
    for kind, array in variants.items():
        ok, encoded = cv2.imencode(".png", array)
        if not ok:
            raise ValueError("Não foi possível codificar o recorte.")
        data = encoded.tobytes()
        result.append({"kind": kind, "content": data, "sha256": hashlib.sha256(data).hexdigest(),
                       "width": right-left, "height": bottom-top, "pixel_bounds": [left, top, right, bottom]})
    return result
