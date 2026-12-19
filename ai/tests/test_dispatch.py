from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from anban_ai.dispatch import dispatch, plan
from anban_ai.intent import recognize
from anban_ai.security import Settings

pytestmark = pytest.mark.anyio
TODAY = "2026-12-16"
NOW = TODAY + "T23:10:00+08:00"


async def queries(text, **context):
    decision = await recognize(AsyncMock(), text, [])
    return {q.name: q.arguments for q in plan(decision, text, {"now": NOW, **context})}


async def test_priority_and_context():
    assert not await queries("我只有十分钟，可以做什么？")
    assert not await queries("只想聊聊天，明天有空吗")
    assert not await queries("别查我今天的步数")
    assert not await queries("明天下午提醒我去图书馆")
    assert not await queries("今天的健康概览", health={"day": TODAY, "values": []})
    assert not await queries("根据我的偏好推荐一个活动", preferences=["摄影"])
    assert not await queries("现在免打扰吗", scene={"scene": "in_class", "muted": True})
    assert not await queries(
        "今天的步数是多少", health={"day": TODAY, "values": [{"metric": "steps"}]}
    )


@pytest.mark.parametrize(
    "text,name,arguments",
    [
        (
            "帮我找明天至少二十五分钟的空档",
            "get_free_time",
            {"date": "2026-12-17", "min_duration_minutes": 25},
        ),
        ("今天有空吗", "get_free_time", {"date": TODAY}),
        ("我哪天有空", "get_free_time", None),
        ("明天和后天的空档", "get_free_time", None),
        ("根据我的偏好推荐一下", "get_user_preferences", {}),
        ("现在免打扰吗", "get_current_scene", {}),
        ("查一下我的成长统计", "get_growth_overview", {}),
        ("看看今天的健康概览", "get_health_overview", {"date": TODAY}),
        (
            "近七天步数趋势",
            "get_health_trends",
            {
                "metric": "steps",
                "start_date": "2026-12-10",
                "end_date": TODAY,
                "include_details": False,
                "granularity": "day",
            },
        ),
        ("最近的心率趋势", "get_health_trends", None),
    ],
)
async def test_read_only_arguments(text, name, arguments):
    assert await queries(text) == {name: arguments}


@pytest.mark.parametrize(
    "url,token",
    [
        ("http://backend.test", "outbound"),
        ("https://backend.test", ""),
        ("", "outbound"),
        ("https://user@backend.test", "outbound"),
        ("https://backend.test?secret=1", "outbound"),
        ("https://backend.test", "s" * 40),
    ],
)
async def test_incomplete_or_unsafe_tools_config(keys, url, token):
    with pytest.raises(ValidationError):
        Settings(tools_base_url=url, tools_service_token=token)


@pytest.mark.parametrize(
    "text",
    [
        "我明天有十分钟空档，给我推荐点什么？",
        "请修改我的偏好，以后别推荐跑步",
        "帮我打开免打扰",
        "我不想按我的偏好推荐",
        "今天我有一小时空闲，想试试摄影",
    ],
)
async def test_mention_is_not_a_read_request(text):
    assert not await queries(text)


async def test_followup_reuses_only_explicit_free_time_topic():
    history = [
        {"role": "user", "text": "今天什么时候有空？"},
        {"role": "assistant", "text": "今天有一个空档。"},
    ]
    text = "那明天呢？"
    llm = AsyncMock()
    result = await recognize(llm, text, history)
    (query,) = plan(result, text, {"now": NOW})
    assert query.name == "get_free_time" and query.arguments == {"date": "2026-12-17"}
    llm.generate_structured.assert_not_awaited()
    history.append({"role": "user", "text": "帮我看看今天的步数"})
    result = await recognize(llm, text, history)
    assert not plan(result, text, {"now": NOW})


async def test_no_health_discovery_without_any_metric_grant(headers):
    tools = AsyncMock()
    name = "get_health_overview"
    context = {"task_id": "task_01", "now": NOW, "tools": [name]}
    grant = Settings().verify_task(headers(task={"tools": [name]})["X-Task-Grant"])
    text = "查一下今天的健康概览"
    decision = await recognize(AsyncMock(), text, [])
    evidence = {}
    progress = [
        i async for i in dispatch(plan(decision, text, context), context, grant, tools, evidence)
    ]
    assert not progress and "授权" in evidence["健康概览"]
    tools.discover.assert_not_awaited()


async def test_availability_with_direct_question():
    assert await queries("明天有没有空？") == {"get_free_time": {"date": "2026-12-17"}}
