import json
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.types import Scope

from estudos.core.bodylimit import BodyLimitMiddleware
from estudos.core.config import get_settings
from estudos.core.realtime import dsn_from, hub
from estudos.modules.activity.router import router as activity_router
from estudos.modules.ai.recordings_router import router as recordings_router
from estudos.modules.ai.router import router as ai_router
from estudos.modules.attempts.router import router as attempts_router
from estudos.modules.auth.router import router as auth_router
from estudos.modules.communities.router import channels_router, invitations_router, messages_router
from estudos.modules.communities.router import router as communities_router
from estudos.modules.communities.ws import router as ws_router
from estudos.modules.exams.router import router as exams_router
from estudos.modules.files import service as files_service
from estudos.modules.files.router import router as files_router
from estudos.modules.learn.router import router as learn_router
from estudos.modules.materials.router import router as materials_router
from estudos.modules.mistakes.router import router as mistakes_router
from estudos.modules.moderation.router import router as reports_router
from estudos.modules.profiles.router import router as profiles_router
from estudos.modules.questions.router import router as questions_router
from estudos.modules.settings.router import router as settings_router
from estudos.modules.social.router import router as posts_router
from estudos.modules.stats.router import router as stats_router
from estudos.modules.study.router import router as study_router
from estudos.modules.subjects.router import router as subjects_router
from estudos.modules.today.router import router as today_router
from estudos.modules.users.router import router as users_router

_MULTIPART_OVERHEAD = 64 * 1024  # delimitadores e cabecalhos das partes
_HEX = "[0-9a-fA-F]"
_AUDIO_PATH = re.compile(rf"/recordings/{_HEX}{{8}}(?:-{_HEX}{{4}}){{3}}-{_HEX}{{12}}/audio")


def body_limit(scope: Scope) -> int:
    """Teto do corpo (arquivo + folga do multipart): só o envio de áudio passa do teto comum.

    O caminho precisa ser exatamente o da rota, também na forma crua: com `%2F`, `//` ou barra no
    fim vale o teto comum.
    """
    path = scope["path"]
    raw = scope.get("raw_path") or path.encode("utf-8", "replace")
    is_audio = (
        scope["method"] == "POST"
        and _AUDIO_PATH.fullmatch(path) is not None
        and raw == path.encode("ascii")
    )
    limit = files_service.MAX_AUDIO_BYTES if is_audio else files_service.MAX_UPLOAD_BYTES
    return limit + _MULTIPART_OVERHEAD


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Sobe e derruba o tempo real. Sem isto (testes com `ASGITransport`) o resto funciona."""
    await hub.start(dsn_from(get_settings().database_url))
    try:
        yield
    finally:
        await hub.stop()


async def _invalid_request(request: Request, exc: RequestValidationError) -> Response:
    """O 422 padrao do FastAPI. Ele repete a entrada recusada, e um surrogate solto nela quebraria
    a codificacao da resposta (500): so esse caractere sai como `?`."""
    body = json.dumps({"detail": jsonable_encoder(exc.errors())}, ensure_ascii=False)
    return Response(
        body.encode("utf-8", "replace"),
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        media_type="application/json",
    )


def create_app() -> FastAPI:
    app = FastAPI(title="Estudos API", version="0.1.0", lifespan=lifespan)
    app.add_exception_handler(RequestValidationError, _invalid_request)

    app.add_middleware(BodyLimitMiddleware, limit=body_limit)

    origins = get_settings().cors_origins
    if origins:  # app nativo nao precisa de CORS; so para web/dev
        app.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.get("/health", tags=["meta"])
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    for router in (
        auth_router,
        users_router,
        subjects_router,
        questions_router,
        attempts_router,
        mistakes_router,
        today_router,
        stats_router,
        study_router,
        learn_router,
        files_router,
        materials_router,
        settings_router,
        exams_router,
        activity_router,
        profiles_router,
        posts_router,
        reports_router,
        communities_router,
        channels_router,
        messages_router,
        invitations_router,
        ai_router,
        recordings_router,
        ws_router,
    ):
        app.include_router(router)
    return app


app = create_app()
