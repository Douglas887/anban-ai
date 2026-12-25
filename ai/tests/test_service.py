import pytest
from jsonschema import Draft202012Validator
from pydantic import ValidationError

pytestmark = pytest.mark.anyio
BASE = "/internal/v1"


def validate_response(spec, operation, response):
    status = str(response.status_code)
    entry = operation["responses"].get(status, operation["responses"]["default"])
    schema = entry["content"]["application/json"]["schema"]
    Draft202012Validator({"components": spec["components"], **schema}).validate(response.json())
    assert response.headers["X-Request-ID"] == response.json()["request_id"]


async def test_discovery(client, headers, spec):
    results = {}
    ids = set()
    for name in ["health", "capabilities", "version"]:
        path = f"{BASE}/{name}"
        response = await client.get(path, headers=headers())
        assert response.status_code == 200
        validate_response(spec, spec["paths"][path]["get"], response)
        ids.add(response.json()["request_id"])
        results[name] = response.json()["data"]
    assert len(ids) == 3
    assert results["health"] == {"status": "degraded"}
    caps = results["capabilities"]
    assert caps["protocol_version"] == results["version"]["protocol_version"] == "1.0"
    assert caps["capabilities"]["text_chat"] is False
    assert not any(caps["capabilities"].values())
    assert caps["block_types"] == [] and caps["max_images"] == 0


@pytest.mark.parametrize(
    "claims",
    [
        {"iss": "wrong"},
        {"sub": "student"},
        {"aud": "another"},
        {"exp": 0},
        {"exp": "bad"},
    ],
)
async def test_reject_invalid_caller(client, headers, claims):
    response = await client.get(f"{BASE}/health", headers=headers(service=claims))
    assert response.status_code == 401
    assert response.json()["code"] == (10001 if claims.get("exp") == 0 else 10004)


async def test_all_operations_require_correct_credentials(client, spec, headers):
    for path, methods in spec["paths"].items():
        for method, operation in methods.items():
            url = path.replace("{id}", "task_01")
            anonymous = await client.request(method, url)
            assert anonymous.status_code == 401
            validate_response(spec, operation, anonymous)
            if "TaskGrant" not in operation["security"][0]:
                continue
            no_grant = await client.request(method, url, headers=headers())
            assert no_grant.status_code == 403 and no_grant.json()["code"] == 20002
            validate_response(spec, operation, no_grant)
            kwargs = {}
            if method == "post":
                body = operation["requestBody"]["content"]["application/json"]["example"]
                kwargs["json"] = body
            response = await client.request(method, url, headers=headers(task={}), **kwargs)
            validate_response(spec, operation, response)
            expected = {
                "postTasks": (422, 20003),
                "getTasksId": (404, 90006),
            }.get(operation["operationId"], (503, 20001))
            assert (response.status_code, response.json()["code"]) == expected, path


@pytest.mark.parametrize(
    "task",
    [
        {"task_id": "other"},
        {"tools": []},
        {"sub": ""},
        {"exp": 0},
        {"grant_version": 0},
        {"aud": "wrong"},
        {"iss": "wrong"},
        {"tools": "get_free_time"},
    ],
)
async def test_task_scope(client, spec, headers, task):
    path = f"{BASE}/chat"
    body = spec["paths"][path]["post"]["requestBody"]["content"]["application/json"]["example"]
    body = {**body, "context": {**body["context"], "tools": ["get_free_time"]}}
    response = await client.post(path, json=body, headers=headers(task=task))
    assert response.status_code == 403 and response.json()["code"] == 20002


async def test_task_path_and_token_separation(client, headers):
    path = f"{BASE}/tasks/task_01"
    assert (await client.get(path, headers=headers(task={"task_id": "other"}))).status_code == 403
    auth = headers()
    auth["X-Task-Grant"] = auth["Authorization"].split()[1]
    assert (await client.get(path, headers=auth)).status_code == 403


async def test_health_context_requires_granted_date_and_metric(client, spec, headers):
    path = f"{BASE}/chat"
    example = spec["paths"][path]["post"]["requestBody"]["content"]["application/json"]["example"]
    health = {
        "day": "2026-12-16",
        "values": [{"metric": "steps", "unit": "steps", "status": "missing", "source": "demo"}],
    }
    body = {**example, "context": {**example["context"], "health": health}}
    for task, expected in [
        ({"metrics": ["steps"], "end_date": "2026-12-16"}, 503),
        ({"metrics": ["heart_rate"]}, 403),
        ({"metrics": ["steps"], "start_date": "2026-12-17"}, 403),
    ]:
        result = await client.post(path, headers=headers(task=task), json=body)
        assert result.status_code == expected


async def test_standard_error_for_unknown_route(client):
    response = await client.get(f"{BASE}/unknown")
    assert response.status_code == 404
    assert response.json()["code"] == 90006
    assert response.json()["request_id"] == response.headers["X-Request-ID"]


@pytest.mark.parametrize("body", [b"{", b"null", b'{"user_id":"secret-value"}'])
async def test_invalid_body(client, headers, body):
    response = await client.post(f"{BASE}/chat", content=body, headers=headers(task={}))
    assert response.status_code == 400 and response.json()["code"] == 90001
    assert "secret-value" not in response.text


async def test_missing_or_reused_keys_fail_startup(keys, monkeypatch):
    from anban_ai.main import create_app

    for secret in ["", "short", keys[0]]:
        monkeypatch.setenv("AI_TASK_SECRET", secret)
        with pytest.raises((ValueError, ValidationError)) as error:
            create_app()
        assert keys[0] not in str(error.value)
