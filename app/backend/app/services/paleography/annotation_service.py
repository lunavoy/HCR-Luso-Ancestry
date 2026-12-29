import logging
from uuid import uuid4

from fastapi import HTTPException

from ...repositories.paleography_repository import PaleographyRepository
from ...schemas.paleography import AnnotationCreate, AnnotationUpdate, Geometry
from .geometry_service import check_line_overlap
from .crop_service import extract_crops

logger = logging.getLogger(__name__)


class AnnotationService:
    def __init__(self, repository=None):
        self.repo = repository or PaleographyRepository()

    def writable(self, glyph_id, user, revision):
        glyph = self.repo.get(glyph_id, sign_images=False)
        if glyph["created_by"] != str(user.id) and not (user.app_metadata or {}).get("workspace_admin"):
            raise HTTPException(403, "Somente o autor ou um administrador pode alterar esta anotação.")
        if glyph["revision"] != revision:
            raise HTTPException(409, "A anotação foi alterada. Recarregue antes de salvar.")
        return glyph

    def check_word(self, word_id, line_id):
        if word_id and self.repo.one("words", word_id)["line_id"] != str(line_id):
            raise HTTPException(422, "A palavra deve pertencer à linha selecionada.")

    def create(self, request: AnnotationCreate, user):
        line, region, page, transcriptions = self.repo.context(request.line_id)
        if not page.get("sha256") or page["sha256"] != request.source_sha256:
            raise HTTPException(409, "A imagem precisa ter o SHA-256 original confirmado pela segmentação.")
        self.check_word(request.word_id, request.line_id)
        try:
            check_line_overlap(request.geometry, line["polygon"], page["width_px"], page["height_px"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        glyph_id = str(uuid4())
        payload = {"id": glyph_id, "page_id": page["id"], "line_id": str(request.line_id),
                   "word_id": str(request.word_id) if request.word_id else None,
                   "source_sha256": page["sha256"], "image_width": page["width_px"], "image_height": page["height_px"],
                   "source_snapshot": {"document_id": page["document_id"], "page_id": page["id"],
                       "line_id": line["id"], "line_polygon": line["polygon"], "line_baseline": line.get("baseline"),
                       "region_id": region["id"], "record_id": region.get("record_id"),
                       "transcriptions": transcriptions, "word_id": str(request.word_id) if request.word_id else None},
                   "geometry": request.geometry.model_dump(), "label": request.label.with_unicode()}
        self.repo.save("create", payload, user.id)
        return self.repo.get(glyph_id)

    def update(self, glyph_id, request: AnnotationUpdate, user):
        glyph = self.writable(glyph_id, user, request.expected_revision)
        if not glyph.get("line_id"):
            raise HTTPException(409, "A linha de origem foi removida. O histórico e os recortes foram preservados.")
        self.check_word(request.word_id, glyph["line_id"])
        try:
            check_line_overlap(request.geometry, glyph["source_snapshot"]["line_polygon"],
                               glyph["image_width"], glyph["image_height"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        self.repo.save("update", {"id": str(glyph_id), "geometry": request.geometry.model_dump(),
                       "label": request.label.with_unicode(), "word_id": str(request.word_id) if request.word_id else None},
                       user.id, request.expected_revision)
        return self.repo.get(glyph_id)

    def process(self, glyph_id, revision, user, content):
        glyph = self.writable(glyph_id, user, revision)
        try:
            crops = extract_crops(content, Geometry.model_validate(glyph["geometry"]),
                                  glyph["image_width"], glyph["image_height"], glyph["source_sha256"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        uploaded = []
        images = []
        try:
            batch = str(uuid4())
            for crop in crops:
                path = f'{glyph["page_id"]}/{glyph_id}/{batch}/{crop["kind"]}.png'
                self.repo.upload(path, crop.pop("content"))
                uploaded.append(path)
                images.append({**crop, "storage_path": path})
            self.repo.save("process", {"id": str(glyph_id), "images": images}, user.id, revision)
        except Exception:
            try:
                self.repo.cleanup(uploaded)
            except Exception:
                logger.exception("Falha ao limpar recortes sem referência: %s", uploaded)
            raise
        return self.repo.get(glyph_id)

    def validate(self, glyph_id, revision, user):
        glyph = self.writable(glyph_id, user, revision)
        if not glyph.get("line_id"):
            raise HTTPException(409, "A linha de origem foi removida; esta amostra exige nova associação.")
        if not any(image["kind"] == "original" for image in glyph["images"]):
            raise HTTPException(422, "Gere o recorte original antes de validar a identificação.")
        line, _region, page, _texts = self.repo.context(glyph["line_id"])
        if page.get("sha256") != glyph["source_sha256"] or line["polygon"] != glyph["source_snapshot"]["line_polygon"]:
            raise HTTPException(409, "A imagem ou a linha mudou desde a anotação. Revise a origem antes de validar.")
        # Desconhecidos podem ser revisados cientificamente, mas não são classes de treino.
        self.repo.save("validate", {"id": str(glyph_id)}, user.id, revision)
        return self.repo.get(glyph_id)
