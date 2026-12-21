import json

import httpx
import pytest

from anban_ai.contracts import TOOL_NAMES, TOOLS
from anban_ai.errors import ServiceError
from anban_ai.security import Settings
from anban_ai.tools import ToolsClient

pytestmark = pytest.mark.anyio
BASE = "/internal/v1/tools"
NAME = "get_free_time"
ARGS = {"date": "2026-12-17"}
INFO = {"name": NAME, "description": "查询空档", "input_schema": {}, "output_schema": {}}
RESULT = {"tool_name": NAME, "call_id": "c1", "result": []}


def success(data):
    return httpx.Response(
        200, json={"code": 0, "message": "success", "data": data, "request_id": "r"}
    )


@pytest.fixture
def grant(headers):
    token = headers(task={"tools": [NAME, "get_user_profile"]})["X-Task-Grant"]
    return Settings().verify_task(token)


@pytest.fixture
async def tools(grant):
    requests = []
    replies = []

    def handle(request):
        requests.append(request)
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    async with httpx.AsyncClient(
        base_url="https://backend.test",
        transport=httpx.MockTransport(handle),
        follow_redirects=True,
    ) as http:
        client = ToolsClient(http, "outbound", grant, {"task_id": "task_01", "tools": [NAME]})
        yield client, requests, replies


async def test_api12_all_operations(tools, grant):
    client, requests, replies = tools
    replies.extend(
        [
            success(
                {"protocol_version": "1.0", "tools": [INFO, {**INFO, "name": "get_user_profile"}]}
            ),
            success(INFO),
            success(RESULT),
        ]
    )
    assert await client.discover() == [INFO]
    assert await client.describe(NAME) == INFO
    assert await client.invoke(NAME, "c1", ARGS) == []
    assert [(r.method, r.url.path) for r in requests] == [
        ("GET", BASE),
        ("GET", f"{BASE}/{NAME}"),
        ("POST", f"{BASE}/invoke"),
    ]
    assert json.loads(requests[-1].content) == {
        "tool_name": NAME,
        "call_id": "c1",
        "arguments": ARGS,
    }
    for request in requests:
        assert request.headers["Authorization"] == "Bearer outbound"
        assert request.headers["X-Task-Grant"] == grant.token


@pytest.mark.parametrize(
    "name, args, code",
    [
        ("get_user_profile", {}, 20002),
        ("other", {}, 20002),
        (NAME, {"user_id": "other", **ARGS}, 20003),
        (NAME, {"date": "2026-02-30"}, 20003),
    ],
)
async def test_denied_locally(tools, name, args, code):
    client, requests, _ = tools
    with pytest.raises(ServiceError) as error:
        await client.invoke(name, "c1", args)
    assert error.value.code == code and not requests


@pytest.mark.parametrize(
    "reply",
    [
        success({**RESULT, "call_id": "other"}),
        success({**RESULT, "tool_name": "get_user_profile", "result": {}}),
        success({**RESULT, "result": [{"start": "unknown"}]}),
        httpx.Response(307, headers={"Location": "https://other.test"}),
        httpx.ReadTimeout("timeout"),
    ],
)
async def test_invalid_or_unavailable_tool(tools, reply):
    client, requests, replies = tools
    replies.append(reply)
    with pytest.raises(ServiceError) as error:
        await client.invoke(NAME, "c1", ARGS)
    assert error.value.code == 20001 and len(requests) == 1


async def test_authorization_revoked_after_discovery(tools):
    client, requests, replies = tools
    replies.extend(
        [
            success({"protocol_version": "1.0", "tools": [INFO]}),
            httpx.Response(
                403, json={"code": 20002, "message": "denied", "data": None, "request_id": "r"}
            ),
        ]
    )
    await client.discover()
    with pytest.raises(ServiceError) as error:
        await client.invoke(NAME, "c1", ARGS)
    assert error.value.code == 20002 and len(requests) == 2


async def test_all_tool_names_have_matching_results():
    branches = TOOLS.components["schemas"]["Result"]["oneOf"]
    assert len(TOOL_NAMES) == 22
    assert TOOL_NAMES == {item["properties"]["tool_name"]["const"] for item in branches}


async def test_trend_scope_and_repeated_call_id(headers):
    name = "get_health_trends"
    token = headers(
        task={
            "tools": [name],
            "metrics": ["steps"],
            "start_date": "2026-12-10",
            "end_date": "2026-12-17",
        }
    )["X-Task-Grant"]
    grant = Settings().verify_task(token)
    args = {"metric": "steps", "start_date": "2026-12-10", "end_date": "2026-12-17"}
    trend = {
        "metric": "steps",
        "granularity": "day",
        "unit": "steps",
        "points": [],
        "baselines": [],
    }
    calls = []

    def handle(request):
        calls.append(request)
        result = {"trend": trend}
        call_id = json.loads(request.content)["call_id"]
        if call_id == "unexpected":
            result["details"] = {"items": [], "has_more": False}
        return success({"tool_name": name, "call_id": call_id, "result": result})

    async with httpx.AsyncClient(
        base_url="https://backend.test", transport=httpx.MockTransport(handle)
    ) as http:
        client = ToolsClient(http, "outbound", grant, {"task_id": "task_01", "tools": [name]})
        for override in [
            {"metric": "heart_rate"},
            {"include_details": True},
            {"start_date": "2026-12-09"},
            {"end_date": "2026-12-18"},
        ]:
            with pytest.raises(ServiceError) as error:
                await client.invoke(name, "forbidden", {**args, **override})
            assert error.value.code == 20002
        assert not calls
        assert await client.invoke(name, "allowed", args) == {"trend": trend}
        with pytest.raises(ServiceError) as error:
            await client.invoke(name, "allowed", args)
        assert error.value.code == 20003 and len(calls) == 1
        with pytest.raises(ServiceError) as error:
            await client.invoke(name, "unexpected", args)
        assert error.value.code == 20002


async def test_tool_identity_and_protocol_mismatch(tools):
    client, _, replies = tools
    replies.extend(
        [success({"protocol_version": "2.0", "tools": []}), success({**INFO, "name": "other"})]
    )
    with pytest.raises(ServiceError):
        await client.discover()
    with pytest.raises(ServiceError):
        await client.describe(NAME)
    with pytest.raises(ServiceError) as error:
        await client.describe("get_user_profile")
    assert error.value.code == 20002


async def test_mismatched_metric_in_trend_readings(headers):
    name = "get_health_trends"
    token = headers(task={"tools": [name], "metrics": ["steps"], "allow_details": True})[
        "X-Task-Grant"
    ]
    grant = Settings().verify_task(token)
    args = {
        "metric": "steps",
        "start_date": "2026-12-10",
        "end_date": "2026-12-17",
        "include_details": True,
    }
    reading = {
        "id": "example",
        "start": "2026-12-12T13:00:00+08:00",
        "invalid": False,
        "version": 1,
        "value": {
            "metric": "heart_rate",
            "unit": "bpm",
            "status": "available",
            "source": "demo",
            "value": 77,
        },
    }
    data = {
        "trend": {
            "metric": "steps",
            "granularity": "day",
            "unit": "steps",
            "points": [],
            "baselines": [],
        },
        "details": {"items": [reading], "has_more": False},
    }
    reply = success({"tool_name": name, "call_id": "c1", "result": data})
    async with httpx.AsyncClient(
        base_url="https://backend.test", transport=httpx.MockTransport(lambda request: reply)
    ) as http:
        client = ToolsClient(http, "outbound", grant, {"task_id": "task_01", "tools": [name]})
        with pytest.raises(ServiceError) as error:
            await client.invoke(name, "c1", args)
        assert error.value.code == 20002
