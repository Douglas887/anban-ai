"""Structured draft recognition with synthetic files and mocked, isolated transports."""

import asyncio
import base64
import io
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from PIL import Image, PngImagePlugin

from anban_ai.contracts import SERVICE
from anban_ai.llm.client import LLMClient
from anban_ai.llm.errors import ModelError
from anban_ai.main import create_app

pytestmark = pytest.mark.anyio
PATH = "/internal/v1/timetable/recognize"
CAPS = "/internal/v1/capabilities"
TIME = dict(weekday=1, first_slot=1, last_slot=2, weeks=[1, 3], location="A101")
COURSE = dict(name="高等数学", teacher="王老师", times=[TIME])


def picture(fmt="PNG"):
    f = io.BytesIO()
    meta = PngImagePlugin.PngInfo()
    meta.add_text("Author", "private-meta")
    Image.new("RGB", (64, 40), "white").save(f, format=fmt, pnginfo=meta)
    return f.getvalue()


@pytest.fixture
def body(spec):
    import copy

    data = copy.deepcopy(
        spec["paths"][PATH]["post"]["requestBody"]["content"]["application/json"]["example"]
    )
    data["images"] = [
        dict(
            url="https://files.test/image?sig=private-signature",
            expires_at=(datetime.now(UTC) + timedelta(days=90)).isoformat(),
        )
    ]
    data["semester"]["details"].update(
        weeks=16,
        slots=[dict(slot=1, start="08:00", end="08:45"), dict(slot=2, start="08:55", end="09:40")],
    )
    return data


@pytest.fixture
async def api(headers, provider, monkeypatch):
    monkeypatch.setenv("AI_TIMETABLE_MODEL", "demo-vision")
    monkeypatch.setenv("AI_TIMETABLE_IMAGE_HOSTS", "files.test")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    app = create_app()
    state = SimpleNamespace(
        requests=[],
        model=AsyncMock(return_value=SimpleNamespace(data={"courses": [COURSE], "issues": []})),
        image=picture(),
        mime="image/png",
        status=200,
    )

    def file(req):
        assert req.method == "GET" and req.url.host == "files.test"
        assert not ({"authorization", "x-task-grant", "cookie"} & set(req.headers))
        state.requests.append(req)
        return httpx.Response(
            state.status,
            content=state.image,
            headers={"content-type": state.mime, "location": "https://elsewhere.test/"},
        )

    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http,
    ):
        assert app.state.vision.provider.model == "demo-vision"
        assert app.state.llm.provider.model == "demo"
        state.app = app
        state.http = http
        app.state.image_transport = httpx.MockTransport(file)
        app.state.vision = SimpleNamespace(generate_structured=state.model)

        async def recognize(data, *, status=202, task=None):
            response = await http.post(PATH, json=data, headers=headers(task=task or {}))
            assert response.status_code == status, response.text
            result = response.json()
            assert "private-" not in response.text
            if status == 202:
                SERVICE.response(PATH, "post", status="202").validate(result)
                return result["data"]
            return result["code"]

        state.post = recognize
        yield state


@pytest.mark.parametrize(
    "fmt,mime", [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")]
)
async def test_synthetic_files_and_capabilities(api, body, headers, fmt, mime, caplog):
    caps = (await api.http.get(CAPS, headers=headers())).json()["data"]
    assert caps["capabilities"]["timetable_recognition"] and caps["max_images"] == 10
    assert not caps["capabilities"]["image_understanding"]
    api.image = picture(fmt)
    api.mime = mime
    body["context"]["preferences"] = ["private-hobby"]
    assert await api.post(body) == {"courses": [COURSE], "issues": []}
    assert len(api.requests) == 1
    args, kwargs = api.model.await_args
    assert len(kwargs["images"]) == 1 and b"private-meta" not in kwargs["images"][0]
    assert "private-" not in str(args) and "task_01" not in str(args) and "id_01" not in str(args)
    assert "private-" not in caplog.text and not api.model.await_args.kwargs.get("stream")


@pytest.mark.parametrize(
    "url",
    [
        "http://files.test/item",
        "https://notfiles.test/item",
        "https://files.test.bad/a",
        "https://files.test@other.test/",
        "https://me:password@files.test/a",
        "https://127.0.0.1/a",
        "https://files.test:8080/a",
        "file:///tmp/a",
    ],
)
async def test_only_trusted_https(api, body, url):
    body["images"].append(body["images"][0] | {"url": url})
    assert await api.post(body, status=403) == 20002
    assert not api.requests and not api.model.called


async def test_expired_link_or_grant(api, body):
    assert await api.post(body, status=403, task={"exp": 1}) == 20002
    body["images"][0]["expires_at"] = "2020-01-01T09:00:00Z"
    assert await api.post(body, status=403) == 20002
    assert not api.requests and not api.model.called


@pytest.mark.parametrize(
    "remote,status,code", [(302, 503, 20001), (403, 403, 20002), (500, 503, 20001)]
)
async def test_transport_failure(api, body, remote, status, code):
    api.status = remote
    assert await api.post(body, status=status) == code
    assert len(api.requests) == 1 and not api.model.called


async def test_invalid_file_size_and_format(api, body):
    assert await api.post(body | {"images": body["images"] * 11}, status=413) == 15002
    api.image = b"not a picture"
    assert await api.post(body, status=415) == 15004
    api.image = picture()
    api.mime = "text/html"
    assert await api.post(body, status=415) == 15004
    api.mime = "image/png"
    api.image = b"x" * (10 * 1024 * 1024 + 1)
    assert await api.post(body, status=413) == 15002
    assert not api.model.called


async def test_partial_draft_out_of_bounds_and_duplicate(api, body):
    api.model.return_value.data = {
        "courses": [
            COURSE,
            COURSE,
            {
                "id": "fake",
                "times": [{"weekday": 2, "first_slot": 2, "last_slot": 4, "weeks": [2, 17]}],
            },
        ],
        "issues": [],
    }
    result = await api.post(body)
    assert len(result["courses"]) == 2 and result["courses"][0] == COURSE
    assert result["courses"][1] == {"times": [{"weekday": 2, "first_slot": 2}]}
    assert {"courses[1].name", "courses[1].times[0].weeks", "courses[1].times[0].last_slot"} <= {
        i["field"] for i in result["issues"]
    }


async def test_week_ranges_clock_matching_multiple_images_and_conflicts(api, body):
    body["images"].append(body["images"][0] | {"url": "https://files.test/page2"})
    api.model.return_value.data = {
        "courses": [
            {
                "name": "语文",
                "times": [{"weekday": 1, "start": "08:00", "end": "09:40", "weeks": "1-8周(单)"}],
            },
            COURSE,
        ],
        "issues": [],
    }
    result = await api.post(body)
    assert len(api.model.await_args.kwargs["images"]) == 2
    row = result["courses"][0]["times"][0]
    assert row == dict(weekday=1, first_slot=1, last_slot=2, weeks=[1, 3, 5, 7])
    assert any("重叠" in i["reason"] for i in result["issues"])


async def test_uncertainty_and_model_issues(api, body):
    api.model.return_value.data = dict(
        courses=[{"name": "英语", "times": [{"weekday": 2}]}],
        issues=[{"field": "courses[0].times[0].weeks", "reason": "模糊", "confidence": 0.4}],
    )
    result = await api.post(body)
    assert result["courses"] == [{"name": "英语", "times": [{"weekday": 2}]}]
    assert any(
        i.get("confidence") == 0.4 and i["field"].endswith(".weeks") for i in result["issues"]
    )
    assert len(result["issues"]) >= 3
    api.model.return_value.data = {"courses": [], "issues": []}
    assert (await api.post(body))["issues"]


async def test_unknown_placeholders_are_not_course_details(api, body):
    api.model.return_value.data = dict(
        courses=[
            dict(name="数学", teacher="未知", times=[dict(location="待定", weeks="2-8周（双周）")])
        ],
        issues=[],
    )
    result = await api.post(body)
    assert result["courses"] == [dict(name="数学", times=[dict(weeks=[2, 4, 6, 8])])]
    assert {"courses[0].teacher", "courses[0].times[0].location"} <= {
        i["field"] for i in result["issues"]
    }


async def test_bad_semester_or_cancelled(api, body):
    body["semester"]["details"]["slots"][0]["end"] = "10:40"
    assert await api.post(body, status=422) == 14003
    assert not api.requests
    body["semester"]["details"]["slots"][0]["end"] = "08:45"
    api.model.side_effect = ModelError("timeout")
    assert await api.post(body, status=504) == 20004
    api.model.side_effect = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await api.post(body)


async def test_disabled_source_keeps_text_only(monkeypatch, headers, body, provider):
    monkeypatch.setenv("AI_TIMETABLE_IMAGE_HOSTS", "")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    app = create_app()
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http,
    ):
        assert not (await http.get(CAPS, headers=headers())).json()["data"]["capabilities"][
            "timetable_recognition"
        ]
        assert (await http.post(PATH, json=body, headers=headers(task={}))).status_code == 503


@pytest.mark.parametrize("mode", ["json_object", "json_schema", "prompt"])
async def test_vision_wire_and_contract(api, body, mode, provider):
    def handler(req):
        wire = json.loads(req.content)
        assert "private-" not in str(wire) and not wire["stream"]
        parts = wire["messages"][-1]["content"]
        assert parts[0]["type"] == "text" and parts[1]["type"] == "image_url"
        data = parts[1]["image_url"]["url"]
        assert data.startswith("data:image/png;base64,")
        assert Image.open(io.BytesIO(base64.b64decode(data.split(",")[1]))).size == (64, 40)
        text = json.dumps(dict(courses=[COURSE], issues=[]))
        return httpx.Response(
            200, json={"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}
        )

    async with LLMClient(
        provider.model_copy(update={"structured_mode": mode}),
        transport=httpx.MockTransport(handler),
    ) as model:
        api.app.state.vision = model
        assert (await api.post(body))["courses"] == [COURSE]
