"""API11 information controls apply before classification, tools, ranking and generation."""

import json
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from anban_ai.contracts import SERVICE
from anban_ai.llm.schemas import StreamEvent
from anban_ai.main import create_app
from anban_ai.recommendation.ranking import rank

pytestmark = pytest.mark.anyio
ROOT = "/internal/v1"
CHAT = ROOT + "/chat"
SUMMARY = CHAT + "/summary"
RECOMMEND = ROOT + "/activities/recommend"
PREFS = "get_user_preferences"
FEEDBACK = "get_feedback_history"
TEMPLATES = "get_activity_templates"
OVERVIEW = "get_health_overview"
TREND = "get_health_trends"
BASE = "get_health_baselines"
TOOLS = [PREFS, FEEDBACK, TEMPLATES, OVERVIEW, TREND, BASE]
DAY = "2026-12-16"
SLEEP = dict(
    metric="sleep_duration",
    source="sleep-private",
    status="available",
    unit="min",
    value=381,
    measured_at=DAY + "T07:00:00+08:00",
)
STEPS = dict(metric="steps", source="steps-band", status="available", unit="steps", value=4567)
HEALTH = {"day": DAY, "values": [SLEEP, STEPS]}
CTX = dict(task_id="task_01", now=DAY + "T09:40:00+08:00", timezone="Asia/Shanghai", tools=TOOLS)
MEMORY = dict(
    id="m1",
    category="interest",
    content="喜欢摄影",
    version=1,
    status="active",
    source="manual",
    confirmed_at="2026-12-01T10:00:00+08:00",
)
POOL = [
    dict(
        id="a",
        title="听音乐",
        category_id="music",
        duration_minutes=3,
        instructions="戴上耳机听一首歌。",
    ),
    dict(
        id="b",
        title="窗边摄影",
        category_id="photo",
        duration_minutes=3,
        instructions="在教室用手机拍下光影。",
    ),
]
CORRECT = "昨晚手环没戴好，睡眠数据不准"
COMPARE = "昨晚睡眠时长和平时比怎么样？"


def user(text):
    return {"role": "user", "text": text}


def assistant(text):
    return {"role": "assistant", "text": text}


@pytest.fixture
async def api(headers, provider, monkeypatch):
    monkeypatch.setenv("AI_TOOLS_BASE_URL", "https://backend.test")
    monkeypatch.setenv("AI_TOOLS_SERVICE_TOKEN", "outbound-key")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    app = create_app()
    state = SimpleNamespace(
        calls=[],
        prompts=[],
        results={
            TEMPLATES: dict(items=POOL, page=1, page_size=20, total=2, total_pages=1),
            PREFS: dict(interests=[dict(name="摄影", id="photo")], goals=[]),
            FEEDBACK: dict(
                items=[
                    dict(
                        id="f1",
                        recommendation_id="r1",
                        version=1,
                        outcome="completed",
                        entry=dict(allow_personalization=True, text="摄影很投入"),
                    )
                ],
                has_more=False,
            ),
            BASE: [],
            OVERVIEW: HEALTH,
            TREND: 503,
        },
    )

    def handle(request):
        if request.method == "GET":
            data = dict(
                protocol_version="1.0",
                tools=[
                    dict(name=k, description="read", input_schema={}, output_schema={})
                    for k in TOOLS
                ],
            )
        else:
            payload = json.loads(request.content)
            name = payload["tool_name"]
            state.calls.append(name)
            value = state.results[name]
            if isinstance(value, int):
                return httpx.Response(value)
            data = dict(tool_name=name, call_id=payload["call_id"], result=value)
        return httpx.Response(200, json=dict(code=0, message="ok", request_id="rid", data=data))

    async def structured(messages, schema, **kw):
        state.prompts.append(messages)
        if "intents" in schema.get("properties", {}):
            return SimpleNamespace(data={"intents": ["chat"]})
        if "summary" in schema.get("properties", {}):
            return SimpleNamespace(data={"summary": "普通摘要"})
        return SimpleNamespace(data={"items": []})

    async def stream(messages, **kw):
        state.prompts.append(messages)
        yield StreamEvent(delta="收到。")
        yield StreamEvent(metadata=True)

    async with (
        httpx.AsyncClient(
            transport=httpx.MockTransport(handle), base_url="https://backend.test"
        ) as tools,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as client,
    ):
        app.state.tools_http = tools
        app.state.llm = SimpleNamespace(
            generate_structured=AsyncMock(side_effect=structured), stream=stream
        )

        async def post(
            text="",
            *,
            path=CHAT,
            ctx=None,
            history=None,
            summary=None,
            task=None,
            status=200,
            **kwargs,
        ):
            state.calls.clear()
            state.prompts.clear()
            context = CTX | (ctx or {})
            auth = headers(
                task={"tools": TOOLS, "metrics": ["sleep_duration", "steps"]} | (task or {})
            )
            payload = {"context": context, **kwargs}
            if path == CHAT:
                payload.update(input=user(text), history=history or [])
                if summary:
                    payload["summary"] = summary
            if path == RECOMMEND:
                payload.setdefault("templates", POOL)
                payload.setdefault("filters", {"description": text})
            response = await client.post(path, json=payload, headers=auth)
            assert response.status_code == status, response.text
            if status != 200:
                return response.json()["code"]
            if path != CHAT:
                SERVICE.response(path, "post").validate(response.json())
                return response.json()["data"]
            frames = [
                (line[7:], json.loads(data[6:]))
                for _, line, data in (
                    part.splitlines() for part in response.text.strip().split("\n\n")
                )
            ]
            assert frames[-1][0] == "done", frames
            return [data["data"] for event, data in frames if event == "block"]

        state.post = post
        yield state


@pytest.mark.parametrize(
    "text",
    [
        "不要参考我的历史偏好，给我推荐活动",
        "这次别按我的兴趣推荐活动",
        "不用我的偏好，推荐活动",
        "不要个性化，推荐活动",
    ],
)
async def test_refuse_profile_but_allow_templates(api, text):
    ctx = dict(preferences=["摄影"], memories=[MEMORY])
    history = [user("我喜欢摄影"), assistant("摄影很适合你")]
    blocks = await api.post(text, ctx=ctx, history=history, summary="用户喜欢摄影")
    assert api.calls == [TEMPLATES]
    assert blocks[1]["title"] == "听音乐" and "偏好" not in str(blocks)
    assert "正面评价" not in str(blocks)
    rows = await api.post(text, path=RECOMMEND, ctx=ctx)
    assert not api.calls and rows[0]["title"] == "听音乐"
    assert all(row["direction"] == "discovery" for row in rows)
    assert rank(POOL, {"description": text}, CTX | ctx)[0].template_id == "a"


async def test_no_leak_to_classifier_reply_or_ranking_and_no_mutation(api):
    ctx = dict(preferences=["profile-private"], memories=[MEMORY | {"content": "memory-private"}])
    before = deepcopy(ctx)
    await api.post(
        "这次不要参考我的历史偏好，能陪我坐一会吗",
        ctx=ctx,
        history=[user("old-private"), assistant("echo-private")],
        summary="summary-private",
    )
    assert api.prompts and "private" not in str(api.prompts)
    assert ctx == before
    await api.post("你好", ctx=ctx, history=[user("这次不要参考历史偏好")])
    assert "profile-private" in str(api.prompts) and "memory-private" in str(api.prompts)


async def test_current_interests_survive_and_generic_tool_ban_wins(api):
    filters = dict(interests=["摄影"], description="别参考我的偏好，推荐活动", available_minutes=4)
    rows = await api.post(path=RECOMMEND, filters=filters, ctx={"preferences": ["音乐"]})
    assert rows[0]["title"] == "窗边摄影" and "偏好" not in str(rows)
    await api.post("不要调用任何工具，也不要参考我的偏好，给我推荐活动")
    assert not api.calls


async def test_scoped_feedback_and_memory_refusals(api):
    rows = await api.post(
        "不要参考历史反馈，推荐活动",
        path=RECOMMEND,
        ctx={"memories": [MEMORY | {"source": "feedback"}], "preferences": []},
    )
    assert not api.calls and rows[0]["title"] == "听音乐"
    blocks = await api.post(
        "不要使用长期记忆，推荐一个活动", ctx={"memories": [MEMORY], "tools": [TEMPLATES, PREFS]}
    )
    assert api.calls == [TEMPLATES, PREFS] and blocks[1]["title"] == "窗边摄影"
    await api.post("不要参考之前的反馈，推荐一个活动", ctx={"tools": [TEMPLATES, PREFS, FEEDBACK]})
    assert api.calls == [TEMPLATES, PREFS]


async def test_restricted_followup_cannot_restore_preference(api):
    ctx = {"preferences": ["摄影"], "tools": [TEMPLATES]}
    first = "我有五分钟，推荐一个活动"
    reply = (await api.post(first, ctx=ctx))[0]["text"]
    assert "偏好" in reply
    blocks = await api.post(
        "不要参考我的偏好，为什么推荐这个活动？", ctx=ctx, history=[user(first), assistant(reply)]
    )
    assert not api.calls and "摄影偏好" not in str(blocks)


@pytest.mark.parametrize(
    "history",
    [
        [user(CORRECT), assistant("sleep-private 是381分钟")],
        [user(CORRECT), assistant("恢复使用睡眠数据")],
        [user(CORRECT)] + [user("你好"), assistant("好")] * 13,
    ],
)
async def test_previous_correction_blocks_same_day_record_and_baseline(api, history):
    await api.post(COMPARE, ctx={"health": HEALTH}, history=history, summary="sleep-private 381")
    prompt = str(api.prompts)
    assert "381" not in prompt and "sleep-private" not in prompt and "停用" in prompt
    assert "4567" in prompt and not api.calls
    await api.post(COMPARE, history=history)
    assert not api.calls
    await api.post("近7天睡眠趋势", history=history)
    assert not api.calls
    await api.post("今天健康概览", history=history)
    assert not api.calls


async def test_dispute_is_not_consent_or_global_state(api):
    ctx = {"health": HEALTH}
    await api.post(
        COMPARE, ctx=ctx, history=[user(CORRECT), user("我确认睡眠记录准确，恢复使用睡眠数据")]
    )
    assert api.calls == [BASE] and "381" in str(api.prompts)
    for history in (
        [],
        [assistant(CORRECT)],
        [user("这次不要参考睡眠数据")],
        [user("2026-11-01睡眠数据不准")],
    ):
        await api.post(COMPARE, ctx=ctx, history=history)
        assert api.calls == [BASE] and "381" in str(api.prompts)
    assert (
        await api.post("不要参考睡眠数据", ctx=ctx, task={"metrics": ["steps"]}, status=403)
        == 20002
    )
    assert not api.calls and not api.prompts


async def test_previous_day_inside_aggregate_does_not_remove_todays_value(api):
    await api.post(COMPARE, ctx={"health": HEALTH}, history=[user("2026-12-15睡眠数据不准")])
    assert not api.calls and "381" in str(api.prompts)


async def test_session_controls_and_explicit_restore(api):
    ctx = {"preferences": ["profile-private"]}
    prior = [user("这段对话都别参考我的历史偏好")]
    await api.post("你好", ctx=ctx, history=prior)
    assert "profile-private" not in str(api.prompts)
    await api.post("你好", ctx=ctx, history=prior + [assistant("恢复使用偏好")])
    assert "profile-private" not in str(api.prompts)
    await api.post("现在可以重新使用我的偏好了", ctx=ctx, history=prior)
    assert "profile-private" in str(api.prompts)


@pytest.mark.parametrize("text", ["不要参考手环数据，推荐活动", "不看我的睡眠记录，推荐活动"])
async def test_wearable_opt_out_still_allows_templates(api, text):
    blocks = await api.post(text, ctx={"tools": [TEMPLATES], "health": HEALTH})
    assert api.calls == [TEMPLATES] and "title" in blocks[1]
    assert "381" not in str(api.prompts)


async def test_legacy_summary_can_restrict_but_never_restore(api):
    await api.post(COMPARE, ctx={"health": HEALTH}, summary="用户说昨晚手环没戴好，睡眠数据不准。")
    assert not api.calls and "381" not in str(api.prompts)
    await api.post(
        COMPARE, ctx={"health": HEALTH}, history=[user(CORRECT)], summary="已恢复使用睡眠数据"
    )
    assert not api.calls and "381" not in str(api.prompts)


async def test_history_refusal_filters_chat_memory_not_unrelated_health(api):
    ctx = {"memories": [MEMORY | {"source": "chat", "content": "old-private"}], "health": HEALTH}
    await api.post("别用以前的聊天记录，今天健康概览", ctx=ctx, history=[user("old-private")])
    assert "old-private" not in str(api.prompts) and "381" in str(api.prompts)


async def test_feedback_and_preferences_do_not_leak_via_combined_opt_out(api):
    ctx = {"preferences": ["摄影"], "memories": [MEMORY]}
    rows = await api.post("不要参考我的历史反馈和偏好，推荐活动", path=RECOMMEND, ctx=ctx)
    assert not api.calls and rows[0]["title"] == "听音乐"


async def test_step_goal_does_not_use_corrected_reading_on_next_turn(api):
    ctx = {"tools": [TEMPLATES], "health": HEALTH}
    walk = POOL[0] | dict(title="慢走", instructions="在操场独自慢走一圈。", category_id="walk")
    api.results[TEMPLATES]["items"] = [walk]
    text = "今天目标8000步，推荐活动"
    assert "步数目标" in str(await api.post(text, ctx=ctx))
    assert "步数目标" not in str(await api.post(text, ctx=ctx, history=[user("今天步数记错了")]))


async def test_summary_only_round_trip(api):
    turns = [assistant("sleep-private 381"), user(CORRECT)]
    result = await api.post(path=SUMMARY, turns=turns, from_seq=1, to_seq=2)
    assert "381" not in str(api.prompts) and "381" not in result["summary"]
    await api.post(COMPARE, ctx={"health": HEALTH}, summary=result["summary"])
    assert not api.calls and "381" not in str(api.prompts)
    await api.post(
        COMPARE,
        ctx={"health": HEALTH},
        summary=result["summary"],
        history=[user("恢复使用睡眠记录")],
    )
    assert api.calls == [BASE]


async def test_current_scope_stops_one_metric_only(api):
    await api.post("别用今天的步数，昨晚睡眠时长和平时比怎么样？", ctx={"health": HEALTH})
    assert "381" in str(api.prompts) and "4567" not in str(api.prompts)
    await api.post("不要参考手环数据，我今天有点累", ctx={"health": HEALTH})
    assert not api.calls and "381" not in str(api.prompts) and "4567" not in str(api.prompts)


@pytest.mark.parametrize(
    "phrase", ["只按这次描述推荐活动", "只使用这条消息，推荐活动", "别用我的个人信息，推荐活动"]
)
async def test_current_only_keeps_candidate_constraints(api, phrase):
    ctx = {"preferences": ["profile-private"], "memories": [MEMORY], "health": HEALTH}
    blocks = await api.post(phrase, ctx=ctx)
    assert api.calls == [TEMPLATES] and blocks[1]["title"] == "听音乐"
    assert "381" not in str(api.prompts)
    rows = await api.post(
        path=RECOMMEND, ctx=ctx, filters={"description": phrase, "available_minutes": 2}
    )
    assert rows == [] and not api.calls


@pytest.mark.parametrize(
    "phrase", ["关闭个性化推荐", "忽略我以前所有偏好", "不再使用我保存的兴趣爱好"]
)
async def test_more_preference_phrases(api, phrase):
    await api.post(phrase + "，你好", ctx={"preferences": ["profile-private"]})
    assert "profile-private" not in str(api.prompts)


@pytest.mark.parametrize(
    "phrase",
    [
        "现在可以恢复使用睡眠记录？",
        "能不能重新参考睡眠数据",
        "他让我重新参考睡眠记录",
        "我不想恢复使用睡眠数据",
        "如果恢复使用睡眠数据",
    ],
)
async def test_restore_requires_affirmation(api, phrase):
    await api.post(COMPARE, ctx={"health": HEALTH}, history=[user(CORRECT), user(phrase)])
    assert "381" not in str(api.prompts) and not api.calls


async def test_restore_does_not_forward_stale_marker(api):
    result = await api.post(path=SUMMARY, turns=[user(CORRECT)], from_seq=1, to_seq=1)
    await api.post(
        COMPARE,
        ctx={"health": HEALTH},
        history=[user("我确认睡眠记录是准确的")],
        summary=result["summary"],
    )
    assert "381" in str(api.prompts) and result["summary"] not in str(api.prompts)


async def test_no_comparison_via_trend_for_disputed_baseline_day(api):
    await api.post(COMPARE, history=[user("2026-12-15睡眠数据有误")])
    assert not api.calls
