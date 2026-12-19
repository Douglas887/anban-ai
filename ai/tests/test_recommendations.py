import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from anban_ai.contracts import SERVICE
from anban_ai.llm.errors import ModelError
from anban_ai.llm.schemas import StreamEvent
from anban_ai.main import create_app

pytestmark = pytest.mark.anyio
PATH = "/internal/v1/activities/recommend"
CHAT = "/internal/v1/chat"
TEMPLATES = "get_activity_templates"
PREFS = "get_user_preferences"
FEEDBACK = "get_feedback_history"
ALL = [TEMPLATES, PREFS, FEEDBACK]
SAMPLES = [
    dict(
        id=f"private{i}", title=title, instructions=steps, duration_minutes=minutes, category_id=key
    )
    for i, (title, steps, minutes, key) in enumerate(
        [
            ("窗边摄影", "独自在教室用手机拍下课桌上的光影。", 3, "photo"),
            ("慢走", "在操场独自慢走一圈。", 5, "walk"),
            ("速写", "在教室用纸笔画下手边的事物。", 4, "sketch"),
            ("听一首歌", "坐在宿舍戴上耳机听一首歌。", 4, "music"),
        ]
    )
]


@pytest.fixture
def body():
    return {
        "context": {
            "task_id": "task_01",
            "tools": [],
            "now": "2026-12-16T09:40:00+08:00",
            "timezone": "Asia/Shanghai",
        },
        "filters": {"available_minutes": 5},
        "templates": SAMPLES,
    }


@pytest.fixture
async def api(keys, headers, provider, monkeypatch):
    monkeypatch.setenv("AI_TOOLS_BASE_URL", "https://backend.test")
    monkeypatch.setenv("AI_TOOLS_SERVICE_TOKEN", "outbound-only")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    data = {
        TEMPLATES: {"items": SAMPLES, "page": 1, "page_size": 20, "total": 4, "total_pages": 1},
        PREFS: {"interests": [{"name": "摄影", "id": "private-interest"}], "goals": []},
        FEEDBACK: {
            "items": [
                {
                    "id": "private-feedback",
                    "recommendation_id": "rec",
                    "outcome": "completed",
                    "version": 1,
                    "entry": {"text": "不喜欢摄影secret-text", "allow_personalization": False},
                }
            ],
            "has_more": False,
        },
    }
    calls = []

    def handle(request):
        assert request.headers["Authorization"] == "Bearer outbound-only"
        if request.method == "GET":
            value = {
                "protocol_version": "1.0",
                "tools": [
                    {"name": n, "description": "test", "input_schema": {}, "output_schema": {}}
                    for n in ALL
                ],
            }
        else:
            payload = json.loads(request.content)
            calls.append(payload)
            name = payload["tool_name"]
            if isinstance(data[name], int):
                return httpx.Response(data[name])
            value = {"tool_name": name, "call_id": payload["call_id"], "result": data[name]}
        return httpx.Response(
            200, json={"data": value, "message": "ok", "code": 0, "request_id": "r"}
        )

    app = create_app()
    async with (
        httpx.AsyncClient(
            transport=httpx.MockTransport(handle), base_url="https://backend.test"
        ) as tools,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http,
    ):
        app.state.tools_http = tools
        prompts = []

        async def edit(messages, schema, **kwargs):
            prompts.append(messages)
            return SimpleNamespace(
                data={
                    "items": [
                        {
                            "index": i["index"],
                            "rationale": i["rationale"],
                            "instructions": "不妨" + i["instructions"],
                        }
                        for i in json.loads(messages[-1]["content"])["items"]
                    ]
                }
            )

        async def stream(messages, **kwargs):
            prompts.append(messages)
            yield StreamEvent(delta="文本建议")
            yield StreamEvent(metadata=True)

        app.state.llm = SimpleNamespace(
            generate_structured=AsyncMock(side_effect=edit), stream=stream
        )

        async def post(body, text=None):
            auth = headers(task={"tools": ALL, "metrics": ["steps"]})
            if text is not None:
                payload = {
                    "context": body["context"],
                    "input": {"role": "user", "text": text},
                    "history": [],
                }
                r = await http.post(CHAT, headers=auth, json=payload)
                assert r.status_code == 200
                return [
                    (e[7:], json.loads(d[6:]))
                    for _, e, d in (f.splitlines() for f in r.text.strip().split("\n\n"))
                ]
            return await http.post(PATH, headers=auth, json=body)

        yield SimpleNamespace(
            post=post, tools=data, calls=calls, prompts=prompts, llm=app.state.llm, http=http
        )


async def test_direct_template_response_and_privacy(api, body):
    body["context"]["preferences"] = ["摄影"]
    body["filters"]["description"] = "请推荐活动，private-text"
    result = await api.post(body)
    assert result.status_code == 200
    SERVICE.response(PATH, "post").validate(result.json())
    activities = result.json()["data"]
    assert len(activities) == 3 and activities[0]["title"] == "窗边摄影"
    assert activities[0]["instructions"].startswith("不妨")
    assert not api.calls and len(api.prompts) == 1
    for word in ("private", "task_01", "outbound-only", "student-1", "category_id"):
        assert word not in str(api.prompts)
    assert "private" not in result.text


async def test_empty_and_no_feasible_candidates(api, body):
    for changes in [{"templates": []}, {"filters": {"available_minutes": 1}}]:
        response = await api.post(body | changes)
        assert response.status_code == 200 and response.json()["data"] == []
    assert not api.prompts and not api.calls


async def test_auth_errors(api, headers, body):
    body["context"]["tools"] = [TEMPLATES]
    result = await api.http.post(PATH, json=body, headers=headers(task={"tools": []}))
    assert result.status_code == 403 and not api.calls
    result = await api.http.post(PATH, json=body, headers=headers(task={"tools": ALL, "exp": 1}))
    assert result.status_code == 403 and not api.prompts


async def test_template_lookup_and_revoke(api, body):
    body["templates"] = []
    body["context"]["tools"] = ALL
    response = await api.post(body)
    assert response.status_code == 200 and len(response.json()["data"]) == 3
    assert [c["tool_name"] for c in api.calls] == ALL
    assert api.calls[0]["arguments"] == {"page": 1, "page_size": 20}
    assert api.calls[-1]["arguments"] == {"limit": 20}
    assert "secret-text" not in str(api.prompts)
    api.tools[TEMPLATES] = 403
    response = await api.post(body)
    assert response.status_code == 403 and response.json()["code"] == 20002
    assert len(api.prompts) == 1


async def test_direct_model_error_preserves_template(api, body):
    api.llm.generate_structured.side_effect = ModelError("timeout")
    result = await api.post(body)
    assert result.status_code == 200
    for activity in result.json()["data"]:
        assert activity["instructions"] in {s["instructions"] for s in SAMPLES}
        assert activity["rationale"]


@pytest.mark.parametrize(
    "text,count",
    [
        ("我有五分钟，推荐几个活动", 2),
        ("只有五分钟，推荐一个活动", 1),
        ("我很烦，推荐点轻松的活动", 1),
        ("想试试新爱好，只有五分钟", 2),
    ],
)
async def test_cards_and_tool_progress(api, headers, body, text, count):
    caps = await api.http.get("/internal/v1/capabilities", headers=headers())
    assert "activity_card" in caps.json()["data"]["block_types"]
    body["context"]["tools"] = ALL
    frames = await api.post(body, text)
    assert frames[0][0] == "start" and frames[-1][0] == "done"
    assert [e for e, d in frames if e.startswith("tool")] == ["tool_start", "tool_end"] * 3
    blocks = [data for event, data in frames if event == "block"]
    assert [b["type"] for b in blocks] == ["text"] + ["activity_card"] * count
    assert len({b["block_id"] for b in blocks}) == len(blocks)
    assert blocks[0]["data"]["text"] == "".join(d["text"] for e, d in frames if e == "delta")
    for block in blocks:
        SERVICE.validator({"$ref": "#/components/schemas/Block"}).validate(block)
    assert "private" not in str(frames) and "secret-text" not in str(api.prompts)


@pytest.mark.parametrize(
    "text",
    [
        "只想聊聊，别推荐活动",
        "帮我分析一下这件事",
        "陪我放松一下",
        "给我一个建议吧",
        "推荐一本书",
        "你为什么推荐这个活动",
    ],
)
async def test_no_cards_for_other_tasks(api, body, text):
    body["context"]["tools"] = ALL
    frames = await api.post(body, text)
    assert frames[-1][0] == "done" and not api.calls
    assert "activity_card" not in str(frames)


@pytest.mark.parametrize("status", [403, 503, 200])
async def test_chat_no_templates(api, body, status):
    body["context"]["tools"] = ALL
    if status == 200:
        api.tools[TEMPLATES].update(items=[], total=0, total_pages=0)
    else:
        api.tools[TEMPLATES] = status
    frames = await api.post(body, "推荐几个活动")
    assert len(api.calls) == 1 and "activity_card" not in str(frames)
    if status == 403:
        assert frames[-1][0] == "error" and not api.prompts
    else:
        assert frames[-1][0] == "done" and "文本建议" in str(frames)


async def test_cancel_during_copy_edit(api, body):
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def block(*args, **kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    api.llm.generate_structured.side_effect = block
    body["context"]["tools"] = [TEMPLATES]
    task = asyncio.create_task(api.post(body, "推荐一个课间活动"))
    await asyncio.wait_for(started.wait(), 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stopped.is_set()


@pytest.mark.parametrize(
    "text",
    [
        "找个活动",
        "给我推荐活动，不要推荐摄影",
        "不想摄影，换一批活动",
        "我想尝试新兴趣",
        "只有五分钟，可以干什么？",
    ],
)
async def test_explicit_activity_requests(api, body, text):
    body["context"]["tools"] = ALL
    frames = await api.post(body, text)
    cards = [v["data"] for n, v in frames if n == "block" and v["type"] == "activity_card"]
    assert frames[-1][0] == "done" and cards
    if "摄影" in text:
        assert all(card["category_id"] != "photo" for card in cards)


async def test_ambiguous_time_asks_for_clarification(api, body):
    body["context"]["tools"] = ALL
    frames = await api.post(body, "有五分钟或者十分钟，推荐几个活动")
    assert not api.calls and "activity_card" not in str(frames)
    assert "确认" in str(frames) and frames[-1][0] == "done"


@pytest.mark.parametrize(
    "text",
    ["给我推荐一部轻松的电影", "我不想尝试新兴趣", "先别推荐活动了", "我正在考试，推荐个活动"],
)
async def test_no_implicit_card_reads(api, body, text):
    body["context"]["tools"] = ALL
    frames = await api.post(body, text)
    assert not api.calls and "activity_card" not in str(frames)


async def test_answer_extra_question_from_context(api, body):
    body["context"]["tools"] = ALL
    body["context"]["health"] = {
        "day": "2026-12-16",
        "values": [
            {
                "metric": "steps",
                "unit": "steps",
                "status": "available",
                "value": 251,
                "source": "band",
            }
        ],
    }
    frames = await api.post(body, "今天步数多少，推荐一个活动")
    assert "文本建议" in str(frames) and "activity_card" in str(frames)
    assert "251" in str(api.prompts[-1])
    assert "private" not in str(api.prompts)


async def test_exclude_phone_in_chat(api, body):
    body["context"]["tools"] = ALL
    frames = await api.post(body, "推荐一个不用手机的活动")
    assert "activity_card" in str(frames)
    assert "窗边摄影" not in str(frames)


async def test_competition_demo(api, body):
    ctx = body["context"]
    ctx["scene"] = {"scene": "class_break", "muted": False, "until": "2026-12-16T09:45:00+08:00"}
    body["templates"] = [
        *SAMPLES,
        dict(
            id="run",
            category_id="running",
            title="慢跑",
            instructions="在操场慢跑。",
            duration_minutes=8,
        ),
    ]

    async def show(label, **changes):
        result = await api.post(body | {"filters": body["filters"] | changes})
        assert result.status_code == 200
        activities = result.json()["data"]
        assert len(activities) == 3 and all(a["duration_minutes"] <= 5 for a in activities)
        print(label, " → ".join(a["title"] for a in activities))
        return [a["title"] for a in activities]

    initial = await show("五分钟课间")
    assert initial[0] == "慢走"
    ctx["preferences"] = ["摄影"]
    interest = await show("喜欢摄影")
    assert interest[0] == "窗边摄影" and interest.index("慢走") < interest.index("速写")
    ctx["memories"] = [
        {
            "id": "mid",
            "category": "interest",
            "source": "manual",
            "version": 1,
            "status": "active",
            "confirmed_at": "2026-12-14T08:00:00+08:00",
            "content": "课间优先留在室内",
        }
    ]
    indoor = await show("偏好室内")
    assert indoor.index("速写") < indoor.index("慢走")
    assert "窗边摄影" not in await show("今天不想摄影", description="今天不想摄影")
    assert "听一首歌" in await show("探索新兴趣", explore_new=True)
    del ctx["preferences"], ctx["memories"]
    assert await show("撤回偏好") == initial
    ctx["tools"] = ALL
    frames = await api.post(body, "只想聊聊")
    assert frames[-1][0] == "done" and "activity_card" not in str(frames) and not api.calls
    print("只想聊聊  无卡片，无工具查询")


async def test_feedback_integration(api, body):
    body["context"]["tools"] = [FEEDBACK]
    api.tools[FEEDBACK]["items"][0]["entry"] = {"text": "我喜欢摄影", "allow_personalization": True}
    response = await api.post(body)
    assert response.json()["data"][0]["title"] == "窗边摄影"
    assert "我喜欢摄影" not in str(api.prompts)


@pytest.mark.parametrize("direct", [True, False])
async def test_no_personal_reads_if_nothing_fits(api, body, direct):
    body["context"]["tools"] = ALL
    body["filters"]["available_minutes"] = 1
    if not direct:
        body["templates"] = []
    result = await api.post(body)
    assert result.json()["data"] == []
    assert [q["tool_name"] for q in api.calls] == ([] if direct else [TEMPLATES])
    assert "private" not in str(api.prompts)
