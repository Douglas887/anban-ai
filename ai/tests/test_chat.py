import asyncio
import json
from copy import deepcopy

import httpx
import pytest

from anban_ai.contracts import SERVICE
from anban_ai.llm.client import LLMClient
from anban_ai.main import create_app

pytestmark = pytest.mark.anyio
CHAT = "/internal/v1/chat"
SUMMARY = CHAT + "/summary"


@pytest.fixture
def body(spec):
    return deepcopy(
        spec["paths"][CHAT]["post"]["requestBody"]["content"]["application/json"]["example"]
    )


@pytest.fixture
async def chat(keys, provider):
    calls, responses = [], []

    def handle(request):
        calls.append(json.loads(request.content))
        return responses.pop(0)

    app = create_app()
    async with LLMClient(provider, transport=httpx.MockTransport(handle)) as llm:
        app.state.llm = llm
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http:
            yield http, calls, responses


def fragment(text, reason=None):
    choice = {"delta": {"content": text}, "finish_reason": reason}
    return "data: " + json.dumps({"choices": [choice]}, ensure_ascii=False) + "\n\n"


def answer(text):
    return httpx.Response(200, text=fragment(text) + fragment("", "stop") + "data: [DONE]\n\n")


def events(response):
    assert response.status_code == 200 and response.headers["content-type"].startswith(
        "text/event-stream"
    )
    frames = []
    for n, frame in enumerate(response.text.strip().split("\n\n"), 1):
        fields = dict(line.split(": ", 1) for line in frame.split("\n"))
        assert int(fields["id"]) == n
        frames.append((fields["event"], json.loads(fields["data"])))
    return frames


async def test_two_turns_and_summary(chat, headers, body):
    http, calls, replies = chat
    text = "先试试\n窗边摄影。"
    replies.extend(
        [
            answer(text),
            httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {"content": json.dumps({"summary": "用户偏好窗边摄影"})},
                            "finish_reason": "stop",
                        }
                    ]
                },
            ),
            answer("找三种光影。"),
            answer("你好"),
        ]
    )
    auth = headers(task={})
    r = await http.post(CHAT, json=body, headers=auth)
    frames = events(r)
    assert [f[0] for f in frames] == ["start", "delta", "block", "done"]
    assert frames[0][1] == frames[-1][1] == {"generation_id": "task_01"}
    block = frames[2][1]
    assert SERVICE.validator({"$ref": "#/components/schemas/Block"}).is_valid(block)
    assert frames[1][1] == {"block_id": block["block_id"], "text": text}
    assert block["data"]["text"] == text
    turns = [body["input"], {"role": "assistant", "text": text}]
    payload = {"context": body["context"], "from_seq": 5, "to_seq": 6, "turns": turns}
    result = await http.post(SUMMARY, json=payload, headers=auth)
    SERVICE.response(SUMMARY, "post").validate(result.json())
    assert result.json()["data"]["summary"] == "用户偏好窗边摄影"
    assert json.loads(calls[1]["messages"][-1]["content"])["turns"] == turns
    second = {
        **body,
        "summary": result.json()["data"]["summary"],
        "history": turns,
        "input": {"role": "user", "text": "怎么拍？"},
    }
    events(await http.post(CHAT, json=second, headers=auth))
    messages = calls[2]["messages"]
    assert "用户偏好窗边摄影" in str(messages)
    assert [m["content"] for m in messages[-3:]] == [turns[0]["text"], text, "怎么拍？"]
    events(await http.post(CHAT, json=body, headers=auth))
    assert "窗边摄影" not in str(calls[-1])


async def test_context_minimization(chat, headers, body):
    http, calls, replies = chat
    replies.append(answer("收到"))
    memory = {
        "category": "interest",
        "source": "manual",
        "confirmed_at": "2025-01-01T00:00:00Z",
        "version": 1,
        "id": "private-id",
        "status": "active",
        "content": "室内摄影",
    }
    body["context"].update(
        memories=[
            memory,
            {**memory, "status": "review", "content": "未确认"},
            {**memory, "valid_until": "2026-01-01T00:00:00Z", "content": "过期记忆"},
        ],
        preferences=["音乐"],
        tools=["get_free_time"],
    )
    body["history"] = [
        {"role": "user", "text": "旧" * 20000},
        {"role": "assistant", "text": "孤立回答"},
        {"role": "user", "text": "近期内容"},
    ]
    events(await http.post(CHAT, json=body, headers=headers(task={})))
    sent = str(calls[0])
    assert all(word in sent for word in ("室内摄影", "音乐", "近期内容"))
    assert not any(
        word in sent
        for word in (
            "未确认",
            "过期记忆",
            "旧旧",
            "孤立回答",
            "private-id",
            "task_01",
            "get_free_time",
        )
    )


@pytest.mark.parametrize(
    "change,status",
    [
        ({"role": "assistant"}, 400),
        ({"text": "  "}, 400),
        (
            {
                "images": [
                    {"url": "https://example.org/private", "expires_at": "2027-01-01T00:00:00Z"}
                ]
            },
            503,
        ),
        ({"text": "x" * 70000}, 413),
    ],
)
async def test_preflight(chat, headers, body, change, status):
    http, calls, _ = chat
    body["input"].update(change)
    r = await http.post(CHAT, json=body, headers=headers(task={}))
    assert r.status_code == status and r.json()["data"] is None and not calls


async def test_bad_summary_interval(chat, headers, body):
    http, calls, _ = chat
    payload = {"context": body["context"], "from_seq": 5, "to_seq": 4, "turns": [body["input"]]}
    r = await http.post(SUMMARY, json=payload, headers=headers(task={}))
    assert r.status_code == 400 and not calls


async def test_stream_failure_after_partial_text(chat, headers, body):
    http, calls, replies = chat
    replies.append(httpx.Response(200, text=fragment("部分") + "data: bad\n\n"))
    r = await http.post(CHAT, json=body, headers=headers(task={}))
    frames = events(r)
    assert [e for e, _ in frames] == ["start", "delta", "error"]
    assert frames[-1][1]["request_id"] == r.headers["X-Request-ID"]
    assert frames[-1][1]["code"] == 20001 and len(calls) == 1


async def test_cancel_stops_upstream(chat, headers, body):
    http, _, replies = chat
    started = asyncio.Event()
    closed = asyncio.Event()

    class Slow(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield fragment("开头").encode()
            started.set()
            await asyncio.Event().wait()

        async def aclose(self):
            closed.set()

    replies.append(httpx.Response(200, stream=Slow()))
    task = asyncio.create_task(http.post(CHAT, json=body, headers=headers(task={})))
    await asyncio.wait_for(started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert closed.is_set()


async def test_task_cancelled_while_connection_open(chat, headers, body):
    http, _, replies = chat

    class Cancelled(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield fragment("开始").encode()
            raise asyncio.CancelledError()

    replies.append(httpx.Response(200, stream=Cancelled()))
    frames = events(await http.post(CHAT, json=body, headers=headers(task={})))
    assert [name for name, _ in frames] == ["start", "delta", "cancelled"]
    assert frames[0][1] == frames[-1][1]


async def test_expired_grant_stops_stream(chat, headers, body, monkeypatch):
    http, _, replies = chat
    auth = headers(task={})

    class Late(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield fragment("开始").encode()
            monkeypatch.setattr("anban_ai.security.time", lambda: 9999999999)
            yield fragment("迟到").encode()

    replies.append(httpx.Response(200, stream=Late()))
    frames = events(await http.post(CHAT, json=body, headers=auth))
    assert [name for name, _ in frames] == ["start", "delta", "error"]
    assert frames[-1][1]["code"] == 20002 and not frames[-1][1]["retryable"]


async def test_summary_uses_only_supplied_segment_and_handles_timeout(chat, headers, body):
    http, calls, replies = chat
    body["context"]["preferences"] = ["不属于摘要的偏好"]
    payload = {"context": body["context"], "from_seq": 1, "to_seq": 1, "turns": [body["input"]]}

    class TimedOut(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"{"
            raise httpx.ReadTimeout("timeout")

    replies.append(httpx.Response(200, stream=TimedOut()))
    result = await http.post(SUMMARY, json=payload, headers=headers(task={}))
    assert result.status_code == 504 and result.json()["code"] == 20004
    assert "不属于摘要的偏好" not in str(calls)


FREE = "get_free_time"
PREFS = "get_user_preferences"
TRENDS = "get_health_trends"
BASELINES = "get_health_baselines"
OVERVIEW = "get_health_overview"
TOOLS = [FREE, PREFS, TRENDS, BASELINES, OVERVIEW, "preview_create_event"]


@pytest.fixture
async def routed(keys, provider, monkeypatch, headers, body):
    monkeypatch.setenv("AI_TOOLS_BASE_URL", "https://backend.test")
    monkeypatch.setenv("AI_TOOLS_SERVICE_TOKEN", "outbound-only")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    requests, models = [], []
    results = {
        FREE: [{"start": "2026-12-17T16:00:00+08:00", "end": "2026-12-17T17:00:00+08:00"}],
        PREFS: {"interests": [{"id": "private-id", "name": "摄影"}], "goals": []},
    }
    available = list(TOOLS)

    def handle(request):
        if request.url.host == "model.test":
            models.append(json.loads(request.content))
            return answer("示例回答")
        assert request.url.host == "backend.test"
        assert request.headers["Authorization"] == "Bearer outbound-only"
        requests.append(request)
        if request.method == "GET":
            data = {
                "protocol_version": "1.0",
                "tools": [
                    {"name": name, "description": "test", "input_schema": {}, "output_schema": {}}
                    for name in available
                ],
            }
        else:
            payload = json.loads(request.content)
            result = results[payload["tool_name"]]
            if isinstance(result, int):
                return httpx.Response(result)
            data = {
                "tool_name": payload["tool_name"],
                "call_id": payload["call_id"],
                "result": result,
            }
        return httpx.Response(
            200, json={"code": 0, "message": "ok", "request_id": "r", "data": data}
        )

    async def send(self, request):
        await request.aread()
        return handle(request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", send)
    app = create_app()
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http,
    ):
        caps = await http.get("/internal/v1/capabilities", headers=headers())
        assert caps.json()["data"]["capabilities"]["tool_calling"]

        async def run(text, tools=TOOLS, **grant):
            body["context"]["tools"] = tools
            body["input"]["text"] = text
            auth = headers(task={"tools": TOOLS, **grant})
            frames = events(await http.post(CHAT, json=body, headers=auth))
            for req in requests:
                assert req.headers["X-Task-Grant"] == auth["X-Task-Grant"]
            return frames

        yield run, requests, models, results, available


async def test_multiple_tools_and_safe_progress(routed):
    run, requests, models, _, _ = routed
    frames = await run("明天什么时候有空？根据我的偏好推荐一个活动")
    assert [e for e, _ in frames] == [
        "start",
        "tool_start",
        "tool_end",
        "tool_start",
        "tool_end",
        "delta",
        "block",
        "done",
    ]
    assert len(requests) == 3 and requests[0].method == "GET"
    ids = set()
    for i, request in enumerate(requests[1:]):
        payload = json.loads(request.content)
        progress = {k: payload[k] for k in ("call_id", "tool_name")}
        ids.add(progress["call_id"])
        assert frames[i * 2 + 1][1] == progress
        assert frames[i * 2 + 2][1] == {**progress, "ok": True}
    assert len(ids) == 2
    assert len(models) == 1
    sent = str(models[0]["messages"][0])
    assert "16:00" in sent and "摄影" in sent
    for secret in ("private-id", "outbound-only", "task_01", "X-Task-Grant"):
        assert secret not in sent
    assert "摄影" not in str(frames) and "16:00" not in str(frames)


@pytest.mark.parametrize("status,terminal", [(503, "done"), (403, "error")])
async def test_tool_failure_and_revocation(routed, status, terminal):
    run, requests, models, results, _ = routed
    results[FREE] = status
    frames = await run("明天有空吗？")
    assert frames[2][0] == "tool_end" and frames[2][1]["ok"] is False
    assert len(requests) == 2 and frames[-1][0] == terminal
    if status == 403:
        assert frames[-1][1]["code"] == 20002 and not models
    else:
        assert "未获取" in str(models)


@pytest.mark.parametrize("reason", ["context", "discovery", "range", "metric", "listen"])
async def test_never_invoke_outside_scope(routed, reason):
    run, requests, models, _, available = routed
    if reason == "discovery":
        available.remove(FREE)
    if reason == "metric":
        frames = await run("近七天步数趋势")
    elif reason == "range":
        frames = await run("明天有空吗", end_date="2026-12-16")
    elif reason == "listen":
        frames = await run("我很烦，只想聊聊，明天有空吗")
    else:
        frames = await run("明天有空吗", tools=[] if reason == "context" else TOOLS)
    assert [name for name, _ in frames] == ["start", "delta", "block", "done"]
    assert [r.method for r in requests] == (["GET"] if reason == "discovery" else [])
    assert len(models) == 1


async def test_disabled_tools_ask_instead_of_guessing(chat, headers, body):
    http, calls, replies = chat
    body["context"]["tools"] = [FREE]
    body["input"]["text"] = "明天有空吗"
    replies.append(answer("无法查询。"))
    frames = events(await http.post(CHAT, json=body, headers=headers(task={})))
    assert frames[-1][0] == "done" and "未获取" in str(calls)


@pytest.mark.parametrize(
    "at,terminal",
    [
        ("2026-12-11T09:00:00+08:00", "done"),
        ("2026-12-09T09:00:00+08:00", "error"),
    ],
)
async def test_trend_only_in_requested_range(routed, at, terminal):
    run, requests, models, results, _ = routed
    results[TRENDS] = {
        "trend": {
            "metric": "steps",
            "granularity": "day",
            "unit": "steps",
            "baselines": [],
            "points": [{"at": at, "value": 4567, "status": "available"}],
        }
    }
    frames = await run("近七天步数趋势", metrics=["steps"])
    assert frames[-1][0] == terminal and len(requests) == 2
    args = json.loads(requests[-1].content)["arguments"]
    assert args["include_details"] is False
    if terminal == "done":
        assert "4567" in str(models)
    else:
        assert not models and frames[-1][1]["code"] == 20002


async def test_cancel_while_waiting_on_tool(routed, monkeypatch):
    run, requests, models, _, _ = routed
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def wait(self, *args):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setattr("anban_ai.tools.ToolsClient.invoke", wait)
    task = asyncio.create_task(run("明天有空吗"))
    await asyncio.wait_for(started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stopped.is_set() and not models and len(requests) == 1


def sleep_record(**changes):
    value = {
        "metric": "sleep_duration",
        "status": "available",
        "unit": "min",
        "source": "demo-band",
        "value": 381,
        "measured_at": "2026-12-16T07:10:00+08:00",
        "synced_at": "2026-12-16T08:30:00+08:00",
        **changes,
    }
    return {"day": "2026-12-16", "values": [value]}


def baseline(days, mean, **changes):
    return {
        "metric": "sleep_duration",
        "days": days,
        "valid_days": days,
        "unit": "min",
        "label": "decreased",
        "mean": mean,
        **changes,
    }


@pytest.mark.parametrize(
    "status", ["partial", "missing", "outdated", "insufficient_data", "incomparable"]
)
async def test_incomplete_context_never_sends_numeric_claims(routed, body, status):
    run, requests, models, _, _ = routed
    body["context"]["health"] = sleep_record(status=status)
    frames = await run("今天的睡眠时长和往常比怎么样？", metrics=["sleep_duration"])
    assert not requests and frames[-1][0] == "done"
    prompt = models[-1]["messages"][0]["content"]
    assert "381" not in prompt and status in prompt


async def test_personal_state_takes_precedence(routed, body):
    run, requests, models, _, _ = routed
    body["context"]["health"] = sleep_record()
    frames = await run(
        "虽然没睡好，但我现在不累，心情很好，只有五分钟，可以做什么？", metrics=["sleep_duration"]
    )
    assert not requests and frames[-1][0] == "done"
    prompt = models[-1]["messages"][0]["content"]
    assert all(
        v in prompt
        for v in (
            "本人自述",
            "不累",
            "心情很好",
            "没睡好",
            "381",
            "demo-band",
            "07:10",
            "08:30",
            "5 分钟",
        )
    )
    assert "健康评分" in prompt and "同步频率" in prompt


@pytest.mark.parametrize(
    "correction",
    [
        "昨晚手环没戴好，其实睡得很好，帮我看看今天的睡眠时长和往常比如何",
        "今天睡眠时长记错了，忽略这条数据",
        "不要参考手环数据，我今天有点累",
    ],
)
async def test_disputed_readings_never_enter_model_or_trigger_queries(routed, body, correction):
    run, requests, models, _, _ = routed
    body["context"]["health"] = sleep_record()
    frames = await run(correction, metrics=["sleep_duration"])
    assert frames[-1][0] == "done" and not requests
    assert "381" not in str(models) and "demo-band" not in str(models)
    assert "停用" in models[-1]["messages"][0]["content"]


async def test_compare_with_authorized_baselines(routed, body):
    run, requests, models, results, _ = routed
    body["context"]["health"] = sleep_record()
    results[BASELINES] = [baseline(7, 437), baseline(30, 457, valid_days=19)]
    frames = await run("昨晚睡眠时长和平时比如何？", metrics=["sleep_duration"], start_date="2026-11-16")
    assert [r.method for r in requests] == ["GET", "POST"]
    assert json.loads(requests[1].content)["arguments"] == {
        "date": "2026-12-16",
        "metric": "sleep_duration",
    }
    assert [k for k, _ in frames] == ["start", "tool_start", "tool_end", "delta", "block", "done"]
    prompt = models[-1]["messages"][0]["content"]
    assert "437" in prompt and "-56" in prompt and "457" not in prompt
    assert "insufficient_data" in prompt and "decreased" not in prompt
    # The random tool call_id can contain "437" independently of the answer.
    deltas = "".join(data["text"] for event, data in frames if event == "delta")
    assert "437" not in deltas
    assert "437" not in frames[-2][1]["data"]["text"]


@pytest.mark.parametrize("start", ["2026-12-09", "2026-11-17", "2026-12-15"])
async def test_no_baseline_request_when_prior_days_outside_grant(routed, body, start):
    run, requests, models, _, _ = routed
    body["context"]["health"] = sleep_record()
    await run("今天睡眠时长和平时比如何", metrics=["sleep_duration"], start_date=start)
    assert not requests
    assert "超出授权范围" in str(models)


async def test_baselines_for_missing_context_reuse_trend(routed):
    run, requests, models, results, _ = routed
    results[TRENDS] = {
        "trend": {
            "metric": "sleep_duration",
            "granularity": "day",
            "unit": "min",
            "points": [{"at": "2026-12-15T00:00:00+08:00", "status": "available", "value": 391}],
            "baselines": [baseline(7, 436), baseline(30, 485)],
        }
    }
    frames = await run(
        "昨天的睡眠时长和平时比怎么样？",
        metrics=["sleep_duration"],
        start_date="2026-12-08",
        end_date="2026-12-15",
    )
    assert frames[-1][0] == "done" and len(requests) == 2
    assert "436" in str(models) and "-45" in str(models) and "485" not in str(models)


async def test_filter_invalid_tool_data(routed):
    run, _, models, results, _ = routed
    results[OVERVIEW] = sleep_record(status="outdated")
    await run("看看今天的健康概览", metrics=["sleep_duration"])
    assert "381" not in str(models) and "outdated" in str(models)


async def test_trend_partial_or_unknown_never_used_as_complete(routed):
    run, _, models, results, _ = routed
    results[TRENDS] = {
        "trend": {
            "metric": "steps",
            "granularity": "day",
            "unit": "steps",
            "baselines": [],
            "points": [
                {"at": "2026-12-15T00:00:00+08:00", "status": "partial", "value": 7689},
                {"at": "2026-12-14T00:00:00+08:00", "status": "unknown", "value": 3865},
            ],
        }
    }
    await run("近七天步数趋势", metrics=["steps"])
    assert "7689" not in str(models) and "3865" not in str(models) and "partial" in str(models)


async def test_listen_only_omits_health_context(routed, body):
    run, requests, models, _, _ = routed
    body["context"]["health"] = sleep_record()
    await run("我很烦，只想聊聊，别给建议", metrics=["sleep_duration"])
    assert not requests and "381" not in str(models) and "只倾听" in str(models)


async def test_stale_context_not_used_as_current(routed, body):
    run, requests, models, _, _ = routed
    body["context"]["health"] = {**sleep_record(), "day": "2026-12-15"}
    await run("我今天有点累", metrics=["sleep_duration"])
    assert not requests and "381" not in str(models) and "日期不匹配" in str(models)


async def test_uncertain_sleep_detail_does_not_require_exact_metric_wording(routed, body):
    run, requests, models, results, _ = routed
    body["context"]["health"] = sleep_record()
    results[BASELINES] = [baseline(7, 441)]
    await run("昨晚的睡眠和平时比怎么样？我今天有点累", metrics=["sleep_duration"])
    assert len(requests) == 2 and "441" in str(models)


async def test_no_implicit_lookup_from_users_own_comparison(routed):
    run, requests, models, _, _ = routed
    await run("今天我的睡眠时长比平时长，我感觉很有精神", metrics=["sleep_duration"])
    assert not requests and "很有精神" in str(models)


@pytest.mark.parametrize(
    "text,policy",
    [
        ("我真的很烦，今天的步数为什么这么少，先听我说", "只倾听"),
        ("我很烦，带我放松一下", "可随时停止"),
        ("我很难过，帮我分析一下这次争吵", "区分事实和猜测"),
        ("她还把我的消息删了", "只倾听"),
    ],
)
async def test_companionship_limits_context_and_disables_tools(routed, body, text, policy):
    run, requests, models, _, _ = routed
    body["context"].update(health=sleep_record(), preferences=["钢琴偏好"])
    body["history"] = [
        {"role": "user", "text": "今天和室友吵架了，我只想说说"},
        {"role": "assistant", "text": "我在听，后来呢？"},
    ]
    frames = await run(text, metrics=["sleep_duration", "steps"])
    assert [kind for kind, _ in frames] == ["start", "delta", "block", "done"]
    assert not requests and len(models) == 1
    messages = models[0]["messages"]
    prompt = messages[0]["content"]
    assert policy in prompt and "只想说说" in messages[1]["content"]
    assert "381" not in prompt and "钢琴偏好" not in prompt
    assert "健康评分" not in prompt and "按限制给出可行活动" not in prompt
    assert "长期" in prompt


async def test_switch_to_advice_restores_authorized_tools(routed, body):
    run, requests, models, _, _ = routed
    body["history"] = [{"role": "user", "text": "别给我推荐活动，我只想聊聊"}]
    frames = await run("现在请根据我的偏好推荐一个五分钟的活动")
    assert frames[1][1]["tool_name"] == PREFS and len(requests) == 2
    prompt = models[-1]["messages"][0]["content"]
    assert "只倾听" not in prompt and "摄影" in prompt and "5 分钟" in prompt


async def test_chat_summary_does_not_promote_temporary_mode(chat, headers, body):
    http, calls, replies = chat
    replies.append(
        httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {"content": json.dumps({"summary": "本次用户希望倾听"})},
                        "finish_reason": "stop",
                    }
                ]
            },
        )
    )
    payload = {
        "context": body["context"],
        "from_seq": 1,
        "to_seq": 1,
        "turns": [{"role": "user", "text": "今天我只想聊聊"}],
    }
    result = await http.post(SUMMARY, json=payload, headers=headers(task={}))
    assert result.status_code == 200
    assert "陪伴方式" in str(calls) and "长期记忆" in str(calls)


@pytest.mark.parametrize("status", ["available", "partial", "outdated"])
async def test_calibration_protects_every_sleep_delta(chat, body, headers, status):
    http, _, replies = chat
    body["input"]["text"] = "我今天睡眠怎么样？我现在精神挺好"
    body["context"].update(tools=[], health=sleep_record(status=status))
    replies.append(
        httpx.Response(
            200,
            text=fragment("你昨晚睡了八")
            + fragment("小时，肯定很焦虑。")
            + fragment("", "stop")
            + "data: [DONE]\n\n",
        )
    )
    frames = events(
        await http.post(CHAT, json=body, headers=headers(task={"metrics": ["sleep_duration"]}))
    )
    assert frames[-1][0] == "done"
    assert "八" not in str(frames) and "焦虑" not in str(frames)
    text = "".join(d["text"] for k, d in frames if k == "delta")
    assert text == frames[-2][1]["data"]["text"] and "精神挺好" in text
    if status == "available":
        assert all(word in text for word in ["381分钟", "07:10", "08:30", "demo-band"])
    else:
        assert "381" not in text and "确认" in text


async def test_calibration_verified_difference_and_timing(routed, body):
    run, _, _, results, _ = routed
    body["context"]["health"] = sleep_record()
    results[BASELINES] = [baseline(7, 437), baseline(30, 457, valid_days=12)]
    frames = await run("昨晚睡眠和平时比怎么样？", metrics=["sleep_duration"])
    text = "".join(d["text"] for k, d in frames if k == "delta")
    assert all(s in text for s in ["381分钟", "7天", "少56分钟", "07:10", "08:30"])
    assert "457" not in text


async def test_calibration_local_day_in_chat_and_tools(routed, body):
    run, requests, models, results, _ = routed
    body["context"].update(
        now="2026-12-15T23:55:00Z",
        timezone="Asia/Shanghai",
        health=sleep_record(synced_at="2026-12-16T07:40:00+08:00"),
    )
    results[BASELINES] = [baseline(7, 400)]
    frames = await run("今天睡眠时长和平时比怎么样？", metrics=["sleep_duration"])
    assert json.loads(requests[-1].content)["arguments"] == {
        "metric": "sleep_duration",
        "date": "2026-12-16",
    }
    assert "381" in str(models) and "少19分钟" in str(frames)


async def test_calibration_conflict_keeps_other_metrics(routed, body):
    run, requests, models, _, _ = routed
    health = sleep_record()
    health["values"] += [
        health["values"][0] | {"value": 499},
        dict(metric="steps", unit="steps", status="available", value=1347, source="band"),
    ]
    body["context"]["health"] = health
    frames = await run(
        "看看今天健康概览，睡眠时长和平时比怎么样？", metrics=["sleep_duration", "steps"]
    )
    assert not requests and "冲突" in str(frames) and "1347步" in str(frames)
    assert all(n not in str(models) for n in ("381", "499"))


async def test_calibration_recent_heart_rate_question_without_day(routed, body):
    run, _, _, _, _ = routed
    body["context"]["health"] = sleep_record(
        metric="heart_rate",
        unit="bpm",
        value=88,
        measured_at=body["context"]["now"],
        synced_at=body["context"]["now"],
    )
    frames = await run("我现在的心率是多少？", metrics=["heart_rate"])
    assert "88次/分" in str(frames)


async def test_calibration_never_contradict_current_report(chat, body, headers):
    http, _, replies = chat
    body["input"]["text"] = "我昨晚没睡好，但现在精神很好"
    body["context"].update(tools=[], health=sleep_record())
    replies.append(answer("看起来你今天非常疲惫。"))
    frames = events(
        await http.post(CHAT, json=body, headers=headers(task={"metrics": ["sleep_duration"]}))
    )
    assert "疲惫" not in str(frames) and "精神很好" in str(frames)


async def test_calibration_reports_separate_device_correction_and_budget(routed, body):
    run, requests, _, _, _ = routed
    body["context"]["health"] = sleep_record()
    frames = await run(
        "手表记录的睡眠时长是5小时，其实我睡了7小时，今天只有5分钟，推荐活动",
        metrics=["sleep_duration"],
        tools=[],
    )
    assert not requests and "睡了7小时" in str(frames) and "381" not in str(frames)
    assert "有几分钟" not in str(frames)
