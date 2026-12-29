import logging
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.routing import APIRoute
from postgrest.exceptions import APIError
from supabase_auth.types import User

from ..core.auth import current_user
from ..repositories.paleography_repository import PaleographyRepository
from ..schemas.paleography import AnnotationCreate, AnnotationUpdate, RevisionRequest
from ..services.paleography.annotation_service import AnnotationService
from .pages import _acquire_image_bytes, REMOTE_IMAGE_MAX_BYTES

logger = logging.getLogger(__name__)


class PaleographyRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def checked(request):
            try:
                return await handler(request)
            except APIError as exc:
                logger.exception("Falha na persistência paleográfica")
                if exc.code in ("PGRST202", "PGRST205", "42P01"):
                    raise HTTPException(503, "Anotação paleográfica indisponível: aplique 040_paleography.sql no SQL Editor do Supabase.") from exc
                raise HTTPException(503, "Não foi possível persistir a anotação. Seus dados não foram confirmados; tente recarregar.") from exc
        return checked


router = APIRouter(prefix="/api/paleography", tags=["paleography"], route_class=PaleographyRoute)


@router.post("/annotations", status_code=201)
def create_annotation(payload: AnnotationCreate, user: User = Depends(current_user)):
    return AnnotationService().create(payload, user)


@router.get("/annotations/{glyph_id}")
def get_annotation(glyph_id: UUID):
    return PaleographyRepository().get(glyph_id)


@router.patch("/annotations/{glyph_id}")
def update_annotation(glyph_id: UUID, payload: AnnotationUpdate, user: User = Depends(current_user)):
    return AnnotationService().update(glyph_id, payload, user)


@router.delete("/annotations/{glyph_id}", status_code=204)
def delete_annotation(glyph_id: UUID, expected_revision: int = Query(ge=1), user: User = Depends(current_user)):
    service = AnnotationService()
    service.writable(glyph_id, user, expected_revision)
    service.repo.save("delete", {"id": str(glyph_id)}, user.id, expected_revision)


@router.get("/annotations/{glyph_id}/history")
def annotation_history(glyph_id: UUID):
    # Histórico continua disponível após exclusão lógica.
    return PaleographyRepository().history(glyph_id)


@router.get("/lines/{line_id}/glyphs")
def line_glyphs(line_id: UUID, offset: int = Query(default=0, ge=0)):
    return PaleographyRepository().list("line_id", line_id, offset)


@router.get("/pages/{page_id}/glyphs")
def page_glyphs(page_id: UUID, offset: int = Query(default=0, ge=0)):
    return PaleographyRepository().list("page_id", page_id, offset)


@router.post("/glyphs/{glyph_id}/process")
async def process_glyph(glyph_id: UUID, expected_revision: int = Form(ge=1),
                        file: UploadFile | None = File(default=None), user: User = Depends(current_user)):
    # Fontes locais usam os bytes da cache já existente; nunca rasterizar o canvas anotado.
    from starlette.concurrency import run_in_threadpool
    service = AnnotationService()
    glyph = await run_in_threadpool(service.writable, glyph_id, user, expected_revision)
    if file:
        content = await file.read(REMOTE_IMAGE_MAX_BYTES + 1)
        if len(content) > REMOTE_IMAGE_MAX_BYTES:
            raise HTTPException(413, "Imagem excede 200 MB.")
    else:
        page = await run_in_threadpool(service.repo.one, "images", glyph["page_id"])
        content = await run_in_threadpool(_acquire_image_bytes, page)
    return await run_in_threadpool(service.process, glyph_id, expected_revision, user, content)


@router.post("/glyphs/{glyph_id}/validate")
def validate_glyph(glyph_id: UUID, payload: RevisionRequest, user: User = Depends(current_user)):
    return AnnotationService().validate(glyph_id, payload.expected_revision, user)
