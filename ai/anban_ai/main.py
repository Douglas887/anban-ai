import json
import tomllib
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from .chat import MAX_CONTEXT_TOKENS, stream_chat, summarize
from .contracts import PROTOCOL_VERSION, SERVICE
from .errors import ServiceError, bad_request
from .llm.client import LLMClient
from .llm.config import load_provider
from .recommendation.service import recommend
from .security import Settings
from .tools import ToolsClient

ROOT = Path(__file__).resolve().parents[1]
VERSION = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
BASE = "/internal/v1"


def discovery_data(enabled: bool, tools_enabled: bool = False) -> dict:
    return {
        f"{BASE}/health": {"status": "ready" if enabled else "degraded"},
        f"{BASE}/version": {"service_version": VERSION, "protocol_version": PROTOCOL_VERSION},
        f"{BASE}/capabilities": {
            "protocol_version": PROTOCOL_VERSION,
            "capabilities": {
                "text_chat": enabled,
                "streaming": enabled,
                "image_understanding": False,
                "tool_calling": enabled and tools_enabled,
                "memory_extraction": False,
                "timetable_recognition": False,
            },
            "max_images": 0,
            "max_context_tokens": MAX_CONTEXT_TOKENS if enabled else 1,
            "block_types": (["text", "activity_card"] if tools_enabled else ["text"])
            if enabled
            else [],
        },
    }


def response(data=None, *, status=200, code=0, message="success") -> JSONResponse:
    request_id = uuid4().hex
    return JSONResponse(
        {"code": code, "message": message, "data": data, "request_id": request_id},
        status_code=status,
        headers={"X-Request-ID": request_id, "Cache-Control": "no-store"},
    )


def create_app() -> FastAPI:
    settings = Settings()
    provider = load_provider()
    endpoints = discovery_data(provider is not None, bool(settings.tools_base_url))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        async with AsyncExitStack() as stack:
            app.state.llm = None
            if provider is not None:
                app.state.llm = await stack.enter_async_context(LLMClient(provider))
                if settings.tools_base_url:
                    app.state.tools_http = await stack.enter_async_context(
                        httpx.AsyncClient(
                            base_url=settings.tools_base_url, timeout=5, trust_env=False
                        )
                    )
            yield

    app = FastAPI(
        docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False, lifespan=lifespan
    )

    @app.exception_handler(ServiceError)
    async def service_error(request: Request, exc: ServiceError):
        return response(status=exc.status, code=exc.code, message=str(exc))

    @app.exception_handler(HTTPException)
    async def route_error(request: Request, exc: HTTPException):
        return response(status=404, code=90006, message="资源不存在或不可见")

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        return response(status=500, code=90008, message="服务内部异常")

    async def discovery(request: Request):
        settings.verify_service(request.headers.get("Authorization", ""))
        return response(endpoints[request.scope["route"].path])

    async def task_endpoint(request: Request):
        settings.verify_service(request.headers.get("Authorization", ""))
        grant = settings.verify_task(request.headers.get("X-Task-Grant", ""))
        path = request.scope["route"].path
        if request.method == "GET":
            grant.check(request.path_params["id"], [])
            raise ServiceError(404, 90006, "任务不存在或不可见")

        try:
            body = await request.json()
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            raise bad_request() from None
        if not SERVICE.request(path).is_valid(body):
            raise bad_request()
        context = body["context"]
        grant.check(context["task_id"], context["tools"])
        if "health" in context:
            grant.check_health(context["health"])
        if path == f"{BASE}/tasks":
            raise ServiceError(422, 20003, "未注册的扩展任务类型")
        llm = request.app.state.llm
        if llm is not None:
            if path in {f"{BASE}/chat", f"{BASE}/activities/recommend"}:
                tools = None
                if settings.tools_base_url and context["tools"]:
                    tools = ToolsClient(
                        request.app.state.tools_http,
                        settings.tools_service_token.get_secret_value(),
                        grant,
                        context,
                    )
                if path == f"{BASE}/chat":
                    return stream_chat(llm, body, grant, tools)
                return response(await recommend(llm, body, grant, tools))
            if path == f"{BASE}/chat/summary":
                return response(await summarize(llm, body, grant))
        raise ServiceError(503, 20001, "AI 能力暂不可用")

    for path, methods in SERVICE.paths.items():
        for method, operation in methods.items():
            endpoint = discovery if path in endpoints else task_endpoint
            app.add_api_route(
                path, endpoint, methods=[method.upper()], name=operation["operationId"]
            )

    return app
