import logging
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .api.account import router as account_router
from .api.community import router as community_router
from .api.help_articles import router as help_articles_router
from .api.historical import router as historical_router
from .api.profiles import router as profile_router, public_router as profiles_public_router
from .api.researchers import router as researchers_router
from .api.admin import router as admin_router
from .api.ai_jobs import router as ai_jobs_router
from .api.missions import router as missions_router
from .api.accuracy import router as accuracy_router
from .api.calibration import router as calibration_router
from .api.invites import admin_router as invites_admin_router, public_router as invites_public_router
from .api.contributions import router as contributions_router
from .api.region_workflow import router as region_workflow_router
from .api.region_reviews import router as region_reviews_router
from .api.segmentation import router as segmentation_router
from .api.segmentar import router as segmentar_router
from .api.lapidar import router as lapidar_router
from .api.contextualizar import router as contextualizar_router
from .api.credits import router as credits_router
from .api.curation import router as curation_router
from .api.imports import router as imports_router
from .api.information_quality import router as information_quality_router
from .api.personal_links import router as family_router
from .core.table_trace import trace_tables
from .api.genealogy import router as genealogy_router
from .api.lexicon import router as lexicon_router
from .api.map import router as map_router
from .api.pages import router as pages_router
from .api.paleography import router as paleography_router
from .api.pericia import router as pericia_router
from .api.place_identity import router as place_identity_router
from .api.persons import router as persons_router
from .api.places import router as places_router
from .api.records import router as records_router
from .api.region_types import router as region_types_router
from .api.scribes import router as scribes_router
from .api.stats import router as stats_router
from .api.training_interest import router as training_interest_router
from .api.training import router as training_router
from .api.village import router as village_router
from .api.word_alignment import router as word_alignment_router
from .api.workspace import router as workspace_router
from .core.auth import public_auth_config, require_workspace_access

app = FastAPI(
    title="HCR Genealogia API",
    description="Backend Python para reconhecimento, segmentação e treinamento HTR.",
    version="0.1.0",
    # Sem telemetria OpenTelemetry do FastAPI: na Vercel o provedor de traços do
    # ambiente a liga, e a chamada de logs dela quebra todas as rotas (500).
    telemetry={"tracing": False, "metrics": False, "logs": False},
)
app.middleware("http")(trace_tables)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)
logger = logging.getLogger(__name__)


@app.exception_handler(Exception)
async def unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Erro não tratado na API")
    # RuntimeError: erros de configuração com mensagens próprias (ex.: chave Supabase).
    detail = str(exc) if isinstance(exc, RuntimeError) else (
        "Erro interno na API. Consulte o terminal do uvicorn para detalhes.")
    return JSONResponse(status_code=500, content={"detail": detail})


for router in (
    pages_router, records_router, workspace_router, map_router, places_router,
    scribes_router, persons_router, lexicon_router, stats_router,
    region_types_router, imports_router, training_router, paleography_router,
    pericia_router, place_identity_router, ai_jobs_router, missions_router, accuracy_router,
    calibration_router, word_alignment_router, information_quality_router, genealogy_router,
    # Curadoria do treino: só administração (rotas fora da matriz de níveis).
    curation_router,
):
    app.include_router(router, dependencies=[Depends(require_workspace_access)])

app.get("/api/auth/config", tags=["auth"])(public_auth_config)
app.include_router(admin_router)
app.include_router(invites_admin_router)
app.include_router(invites_public_router)
app.include_router(account_router)
# Perfil: qualquer conta autenticada (o próprio perfil e cartões públicos).
app.include_router(profile_router)
app.include_router(profiles_public_router)
app.include_router(community_router)
app.include_router(help_articles_router)
app.include_router(researchers_router)
app.include_router(family_router)
app.include_router(historical_router)
app.include_router(contributions_router, dependencies=[Depends(require_workspace_access)])
app.include_router(region_workflow_router, dependencies=[Depends(require_workspace_access)])
app.include_router(region_reviews_router, dependencies=[Depends(require_workspace_access)])
app.include_router(segmentation_router, dependencies=[Depends(require_workspace_access)])
# Três etapas do trabalho (docs/human/product/etapas-e-niveis-de-contribuicao.md).
for stage_router in (segmentar_router, lapidar_router, contextualizar_router):
    app.include_router(stage_router, dependencies=[Depends(require_workspace_access)])
# Créditos da vila: leitura para qualquer conta autenticada (recompensa e autoria).
app.include_router(credits_router)
app.include_router(training_interest_router)
# Vila 3D: leitura para qualquer conta autenticada (incentivo às contribuições).
app.include_router(village_router)

project_directory = Path(__file__).resolve().parents[3]
site_directory = project_directory / "site"
if site_directory.is_dir():
    @app.get("/", include_in_schema=False)
    def landing() -> RedirectResponse:
        return RedirectResponse("/site/")

    app.mount("/site", StaticFiles(directory=site_directory, html=True), name="site")


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    return {"status": "ok"}


class ViteBuild(StaticFiles):
    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            request = Request(scope)
            if (
                exc.status_code != 404
                or request.url.path.lstrip("/").split("/", 1)[0] in {"api", "assets", "site", "health"}
                or Path(path).suffix
                or (
                    request.url.path not in {"/login", "/cadastro", "/workspace", "/tutorial"}
                    and "text/html" not in request.headers.get("accept", "")
                )
            ):
                raise
            response = await super().get_response("index.html", scope)
            response.headers["Cache-Control"] = "no-cache"
            return response


vite_directory = project_directory / "app" / "frontend" / "dist"
if (vite_directory / "index.html").is_file():
    app.mount("/", ViteBuild(directory=vite_directory), name="vite")
