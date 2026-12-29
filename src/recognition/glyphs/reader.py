"""Leitor de letras: reconhece cada caractere manuscrito isolado.

Ciclo de retroalimentação com a leitura por linha (Kraken):

1. Uma pessoa corrige uma linha («João da Silva nasceu...»).
2. O alinhamento forçado (`segmentation.align_words`, nível «chars») acha na
   imagem o trecho de cada letra do texto corrigido.
3. Cada trecho vira um recorte rotulado («J», «o», «ã», «o»...) e o leitor
   de letras é treinado com eles (`train`).
4. Numa linha corrigida, o leitor relê letra por letra (`check`): quando ele
   tem muita certeza de outra letra, aponta a posição para a pessoa conferir
   («na posição 3 o leitor viu "a", o texto diz "o"»). A correção volta para
   as linhas, que alimentam o fine-tuning do Kraken e o próximo treino daqui.

Não substitui a paleografia feita à mão (tabela `glyphs`): é uma ferramenta
automática de conferência, com arquivos próprios em `models/glyphs/`.
"""
from __future__ import annotations

import json
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

import cv2
import numpy as np

SIZE = 48
MIN_EXAMPLES = 5
SUSPICIOUS = 0.85  # certeza mínima do leitor para apontar uma letra


def crop(gray: np.ndarray, polygon: list[list[int]], size: int = SIZE) -> np.ndarray | None:
    """Recorte quadrado da letra (tinta escura em fundo claro → 0..1, tinta = 1)."""
    points = np.asarray(polygon, dtype=np.int32)
    if len(points) < 3:
        return None
    x, y, w, h = cv2.boundingRect(points)
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(gray.shape[1], x + w), min(gray.shape[0], y + h)
    if x1 - x0 < 2 or y1 - y0 < 4:
        return None
    piece = gray[y0:y1, x0:x1].astype(np.float32)
    mask = np.zeros_like(piece, dtype=np.uint8)
    cv2.fillPoly(mask, [points - [x0, y0]], 1)
    piece = np.where(mask > 0, piece, 255.0)
    side = max(piece.shape)
    square = np.full((side, side), 255.0, dtype=np.float32)
    oy, ox = (side - piece.shape[0]) // 2, (side - piece.shape[1]) // 2
    square[oy:oy + piece.shape[0], ox:ox + piece.shape[1]] = piece
    square = cv2.resize(square, (size, size), interpolation=cv2.INTER_AREA)
    ink = 1.0 - square / 255.0
    peak = ink.max()
    return (ink / peak) if peak > 0 else ink


def label_of(char: str) -> str:
    return unicodedata.normalize("NFC", char)


# --- rede ------------------------------------------------------------------

def build_network(classes: int):
    import torch.nn as nn

    def block(a: int, b: int):
        return nn.Sequential(nn.Conv2d(a, b, 3, padding=1), nn.BatchNorm2d(b), nn.ReLU(),
                             nn.Conv2d(b, b, 3, padding=1), nn.BatchNorm2d(b), nn.ReLU(), nn.MaxPool2d(2))
    return nn.Sequential(block(1, 32), block(32, 64), block(64, 128),
                         nn.AdaptiveAvgPool2d(1), nn.Flatten(), nn.Dropout(0.3), nn.Linear(128, classes))


@dataclass
class TrainReport:
    examples: int
    classes: int
    accuracy: float
    epochs: int

    def as_dict(self) -> dict[str, Any]:
        return {"examples": self.examples, "classes": self.classes,
                "validation_accuracy": round(self.accuracy, 4), "epochs": self.epochs}


def train(images: np.ndarray, labels: list[str], out_dir: Path, *, epochs: int = 30,
          device: str | None = None, seed: int = 7) -> TrainReport:
    """Treina o leitor com os recortes rotulados e grava `reader.pt` + `classes.json`."""
    import torch
    import torch.nn.functional as F

    counts: dict[str, int] = {}
    for label in labels:
        counts[label] = counts.get(label, 0) + 1
    classes = sorted(label for label, count in counts.items() if count >= MIN_EXAMPLES)
    if len(classes) < 2:
        raise ValueError("Poucos exemplos: corrija mais linhas antes de treinar o leitor de letras.")
    index = {label: i for i, label in enumerate(classes)}
    keep = [i for i, label in enumerate(labels) if label in index]
    x = torch.tensor(images[keep], dtype=torch.float32).unsqueeze(1)
    y = torch.tensor([index[labels[i]] for i in keep])
    generator = torch.Generator().manual_seed(seed)
    order = torch.randperm(len(keep), generator=generator)
    cut = max(1, int(0.15 * len(keep)))
    val, tr = order[:cut], order[cut:]
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    net = build_network(len(classes)).to(device)
    optimizer = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=1e-4)
    weights = torch.tensor([1.0 / counts[c] ** 0.5 for c in classes], device=device)
    weights = weights / weights.mean()
    best, best_state = -1.0, None
    for _ in range(epochs):
        net.train()
        for batch in tr[torch.randperm(len(tr), generator=generator)].split(128):
            xb, yb = _augment(x[batch]).to(device), y[batch].to(device)
            loss = F.cross_entropy(net(xb), yb, weight=weights, label_smoothing=0.05)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        net.eval()
        with torch.no_grad():
            accuracy = (net(x[val].to(device)).argmax(1).cpu() == y[val]).float().mean().item()
        if accuracy > best:
            best, best_state = accuracy, {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}
    out_dir.mkdir(parents=True, exist_ok=True)
    torch.save(best_state, out_dir / "reader.pt")
    report = TrainReport(len(keep), len(classes), best, epochs)
    (out_dir / "classes.json").write_text(json.dumps({**report.as_dict(), "labels": classes, "size": SIZE},
                                                     ensure_ascii=False, indent=1), encoding="utf-8")
    return report


def _augment(batch):
    """Pequenas variações de traço: deslocamento, escala e inclinação."""
    import torch
    import torch.nn.functional as F

    n = batch.shape[0]
    angle = (torch.rand(n) - 0.5) * 0.2
    scale = 1.0 + (torch.rand(n) - 0.5) * 0.2
    shear = (torch.rand(n) - 0.5) * 0.3
    theta = torch.zeros(n, 2, 3)
    theta[:, 0, 0] = scale * torch.cos(angle)
    theta[:, 0, 1] = -torch.sin(angle) + shear
    theta[:, 1, 0] = torch.sin(angle)
    theta[:, 1, 1] = scale * torch.cos(angle)
    theta[:, :, 2] = (torch.rand(n, 2) - 0.5) * 0.15
    grid = F.affine_grid(theta, batch.shape, align_corners=False)
    return F.grid_sample(batch, grid, align_corners=False, padding_mode="zeros")


class Reader:
    """Leitor treinado, carregado uma vez."""

    def __init__(self, model_dir: Path, device: str | None = None):
        import torch

        meta = json.loads((model_dir / "classes.json").read_text(encoding="utf-8"))
        self.classes: list[str] = meta["labels"]
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        self.net = build_network(len(self.classes))
        self.net.load_state_dict(torch.load(model_dir / "reader.pt", map_location="cpu"))
        self.net.to(self.device).eval()

    def read(self, crops: np.ndarray) -> tuple[list[str], np.ndarray]:
        import torch

        if len(crops) == 0:
            return [], np.zeros((0,))
        with torch.no_grad():
            x = torch.tensor(crops, dtype=torch.float32).unsqueeze(1).to(self.device)
            probs = torch.softmax(self.net(x), 1).cpu().numpy()
        return [self.classes[i] for i in probs.argmax(1)], probs

    def check(self, gray: np.ndarray, line_text: str, chars: Iterable[dict[str, Any]],
              threshold: float = SUSPICIOUS) -> list[dict[str, Any]]:
        """Letras do texto corrigido que o leitor leu diferente, com muita certeza."""
        units, crops = [], []
        for unit in chars:
            image = crop(gray, unit["polygon"])
            if image is not None:
                units.append(unit)
                crops.append(image)
        found, probs = self.read(np.asarray(crops))
        known = set(self.classes)
        flagged = []
        for unit, guess, row in zip(units, found, probs):
            expected = label_of(unit["char"])
            confidence = float(row.max())
            if expected in known and guess != expected and confidence >= threshold:
                flagged.append({"index": unit["index"], "text": expected, "reader": guess,
                                "confidence": round(confidence, 3),
                                "context": line_text[max(0, unit["index"] - 6): unit["index"] + 7]})
        return flagged


def default_dir(root: Path) -> Path:
    return root / "models" / "glyphs"
