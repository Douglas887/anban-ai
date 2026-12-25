from pathlib import Path
from time import time

import jwt
import pytest
import yaml


@pytest.fixture
def provider():
    from anban_ai.llm.config import Provider

    return Provider(
        name="first",
        base_url="https://model.test/compatible/v1/",
        model="demo",
        api_key="secret-key",
    )


@pytest.fixture(scope="session")
def spec():
    docs = Path(__file__).resolve().parents[2] / "docs" / "api"
    return yaml.safe_load((docs / "openapi-ai-service.yaml").read_text(encoding="utf-8"))


@pytest.fixture
def keys(monkeypatch):
    monkeypatch.setenv("AI_LLM_ENABLED", "false")
    monkeypatch.setenv("AI_TOOLS_BASE_URL", "")
    monkeypatch.setenv("AI_TOOLS_SERVICE_TOKEN", "")
    monkeypatch.setenv("AI_TOOLS_SERVICE_SECRET", "")
    monkeypatch.setenv("AI_TOOLS_ALLOW_LOOPBACK_HTTP", "false")
    monkeypatch.setenv("AI_TIMETABLE_MODEL", "")
    monkeypatch.setenv("AI_TIMETABLE_IMAGE_HOSTS", "")
    monkeypatch.setenv("AI_CHAT_VISION_MODEL", "")
    monkeypatch.setenv("AI_CHAT_IMAGE_HOSTS", "")
    service, task = "s" * 40, "t" * 40
    monkeypatch.setenv("AI_SERVICE_SECRET", service)
    monkeypatch.setenv("AI_TASK_SECRET", task)
    return service, task


@pytest.fixture
def headers(keys):
    def make(*, service=None, task=None):
        base = {"iss": "anban-backend", "aud": "anban-ai", "exp": int(time()) + 120}
        identity = {**base, "sub": "anban-backend", **(service or {})}
        token = jwt.encode(identity, keys[0], algorithm="HS256")
        result = {"Authorization": f"Bearer {token}"}
        if task is not None:
            grant = {
                **base,
                "sub": "student-1",
                "task_id": "task_01",
                "tools": ["get_free_time"],
                "grant_version": 1,
                **task,
            }
            result["X-Task-Grant"] = jwt.encode(grant, keys[1], algorithm="HS256")
        return result

    return make


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def client(keys):
    import httpx

    from anban_ai.main import create_app

    app = create_app()
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=transport, base_url="https://ai.test") as http:
            yield http
