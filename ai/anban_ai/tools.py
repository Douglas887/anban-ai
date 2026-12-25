from typing import Any
from uuid import uuid4

import httpx

from .contracts import PROTOCOL_VERSION, TOOLS
from .errors import ServiceError, denied
from .security import TaskGrant

BASE = "/internal/v1/tools"
DETAIL = BASE + "/{name}"
INVOKE = BASE + "/invoke"


def unavailable() -> ServiceError:
    return ServiceError(503, 20001, "工具服务暂不可用")


class ToolsClient:
    """One instance per task. The caller supplies an AI-to-backend service JWT."""

    def __init__(
        self,
        http: httpx.AsyncClient,
        service_token: str,
        grant: TaskGrant,
        context: dict,
        *,
        allow_loopback_http: bool = False,
    ):
        url = http.base_url
        local = allow_loopback_http and url.scheme == "http" and url.host == "127.0.0.1"
        if (url.scheme != "https" and not local) or not url.host or not service_token.strip():
            raise ValueError("API12 需要安全后端地址和出站服务凭证")
        self._http = http
        self._service_token = service_token
        self._grant = grant
        self._task_id = context["task_id"]
        grant.check(self._task_id, context["tools"])
        self._allowed = frozenset(context["tools"])
        self._calls: set[str] = set()

    async def _request(self, path: str, *, name: str = "", payload: dict | None = None) -> dict:
        method = "post" if payload is not None else "get"
        self._grant.check(self._task_id, [name] if name else [])
        headers = {
            "Authorization": f"Bearer {self._service_token}",
            "X-Task-Grant": self._grant.token,
            "X-Request-ID": uuid4().hex,
        }
        try:
            response = await self._http.request(
                method,
                path.format(name=name),
                headers=headers,
                json=payload,
                follow_redirects=False,
            )
        except httpx.RequestError:
            raise unavailable() from None

        if response.status_code in (401, 403):
            raise denied()
        if response.status_code == 422:
            raise ServiceError(422, 20003, "工具或参数无效")
        if response.status_code != 200:
            raise unavailable()
        try:
            body = response.json()
        except (ValueError, RecursionError):
            raise unavailable() from None
        if not TOOLS.response(path, method).is_valid(body):
            raise unavailable()
        self._grant.check(self._task_id, [])
        return body["data"]

    async def discover(self) -> list[dict]:
        data = await self._request(BASE)
        if data["protocol_version"].split(".")[0] != PROTOCOL_VERSION.split(".")[0]:
            raise unavailable()
        return [item for item in data["tools"] if item["name"] in self._allowed]

    async def describe(self, name: str) -> dict:
        if name not in self._allowed:
            raise denied()
        info = await self._request(DETAIL, name=name)
        if info["name"] != name:
            raise unavailable()
        return info

    async def invoke(self, name: str, call_id: str, arguments: dict) -> Any:
        if name not in self._allowed:
            raise denied()
        payload = {"tool_name": name, "call_id": call_id, "arguments": arguments}
        if not TOOLS.request(INVOKE).is_valid(payload) or call_id in self._calls:
            raise ServiceError(422, 20003, "工具参数无效或调用编号已使用")
        self._grant.check_range(arguments)
        self._calls.add(call_id)
        data = await self._request(INVOKE, name=name, payload=payload)
        if data["tool_name"] != name or data["call_id"] != call_id:
            raise unavailable()
        result = data["result"]
        if name == "get_health_overview":
            self._grant.check_health(result)
        elif name == "get_health_trends":
            metric = arguments["metric"]
            trend = result["trend"]
            if trend["metric"] != metric or any(
                baseline["metric"] != metric for baseline in trend["baselines"]
            ):
                raise denied()
            if "details" in result:
                readings = result["details"]["items"]
                if not arguments.get("include_details") or any(
                    row["value"]["metric"] != metric for row in readings
                ):
                    raise denied()
        elif name == "get_health_baselines":
            if any(item["metric"] != arguments["metric"] for item in result):
                raise denied()
        return result
