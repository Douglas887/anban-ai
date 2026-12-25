"""API11 schedule drafts and authorized API12 lookups, no writes."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from anban_ai.contracts import SERVICE
from anban_ai.main import create_app

pytestmark = pytest.mark.anyio
BASE = "/internal/v1"
PARSE = BASE + "/schedules/parse"
READ = "get_personal_events"
CTX = dict(task_id="task_01", now="2026-12-16T09:40:00+08:00", timezone="Asia/Shanghai", tools=[])
EVENT = dict(
    title="组会",
    start="2026-12-17T14:00:00+08:00",
    end="2026-12-17T15:00:00+08:00",
    timezone="Asia/Shanghai",
    mute_care=True,
    location="教室",
    reminder_minutes=10,
)
ROW = dict(id="real-01", version=1, details=EVENT)


@pytest.fixture
async def api(headers, provider, monkeypatch):
    monkeypatch.setenv("AI_TOOLS_BASE_URL", "https://backend.test")
    monkeypatch.setenv("AI_TOOLS_SERVICE_TOKEN", "outbound-key")
    monkeypatch.setattr("anban_ai.main.load_provider", lambda: provider)
    app = create_app()
    state = SimpleNamespace(calls=[], events=[ROW], available=True, model=AsyncMock())

    def handle(req):
        state.calls.append(req)
        assert req.headers["Authorization"] == "Bearer outbound-key"
        if req.method == "GET":
            tool = dict(name=READ, description="read", input_schema={}, output_schema={})
            data = dict(protocol_version="1.0", tools=[tool] if state.available else [])
        else:
            payload = json.loads(req.content)
            assert payload["tool_name"] == READ
            assert payload["arguments"] == {"start_date": "2026-12-17", "end_date": "2026-12-17"}
            if isinstance(state.events, int):
                return httpx.Response(state.events)
            data = dict(tool_name=READ, call_id=payload["call_id"], result=state.events)
        return httpx.Response(200, json=dict(code=0, message="ok", request_id="r", data=data))

    async with (
        httpx.AsyncClient(
            transport=httpx.MockTransport(handle), base_url="https://backend.test"
        ) as tools,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http,
    ):
        app.state.tools_http = tools
        app.state.llm = SimpleNamespace(generate_structured=state.model)

        async def parse(text, *, ctx=None, read=False, status=200, task=None):
            auth = headers(task={"tools": [READ]} if task is None else task)
            context = CTX | {"tools": [READ] if read else []} | (ctx or {})
            response = await http.post(PARSE, json={"context": context, "text": text}, headers=auth)
            assert response.status_code == status, response.text
            result = response.json()
            if status == 200:
                SERVICE.response(PARSE, "post").validate(result)
                return result["data"]
            return result["code"]

        state.parse = parse
        yield state


async def test_create(api):
    result = await api.parse(
        "帮我安排明天下午两点到三点在教室开组会，提前10分钟提醒，期间免打扰", read=True
    )
    assert result == {"operation": "create", "draft": EVENT}
    assert not api.calls and not api.model.called


async def test_location_and_clock_phrasing(api):
    draft = (await api.parse("我想明天下午2点到3点复习，地点：图书馆"))["draft"]
    assert draft["title"] == "复习" and draft["location"] == "图书馆"
    draft = (await api.parse("从明天开始每天早上八点半读书30分钟"))["draft"]
    assert draft["title"] == "读书" and draft["repeat"] == {"frequency": "daily"}


@pytest.mark.parametrize(
    "text,day,start,end,title",
    [
        ("今天16:30-17:30 自习", 16, "16:30", "17:30", "自习"),
        ("明天晚上七点半开始阅读，持续半小时", 17, "19:30", "20:00", "阅读"),
        ("后天早上8点跑步30分钟", 18, "08:00", "08:30", "跑步"),
        ("下周一下午3点到4点参加社团活动", 21, "15:00", "16:00", "参加社团活动"),
        ("2026-12-23 14:15至15:45 小组讨论", 23, "14:15", "15:45", "小组讨论"),
        ("12月25日10点到11点交作业", 25, "10:00", "11:00", "交作业"),
        ("明天上午十点开会一个半小时", 17, "10:00", "11:30", "开会"),
        ("明天14点去图书馆自习一小时", 17, "14:00", "15:00", "去图书馆自习"),
        ("我明天下午两点到三点在图书馆复习数学", 17, "14:00", "15:00", "复习数学"),
    ],
)
async def test_local_dates(api, text, day, start, end, title):
    draft = (await api.parse(text))["draft"]
    assert draft["title"] == title
    assert draft["start"] == f"2026-12-{day}T{start}:00+08:00"
    assert draft["end"] == f"2026-12-{day}T{end}:00+08:00"
    assert not draft["mute_care"] and "reminder_minutes" not in draft


async def test_midnight_and_weekly(api):
    draft = (await api.parse("明晚23:30阅读一小时"))["draft"]
    assert draft["end"] == "2026-12-18T00:30:00+08:00"
    weekly = (await api.parse("每周一、三、五晚上七点到八点练琴，直到2027-01-31"))["draft"]
    assert weekly["repeat"] == dict(frequency="weekly", weekdays=[1, 3, 5], until="2027-01-31")
    assert weekly["start"] == "2026-12-16T19:00:00+08:00"
    daily = (await api.parse("每天早上7:00跑步30分钟"))["draft"]
    assert daily["start"] == "2026-12-17T07:00:00+08:00"
    assert daily["repeat"] == {"frequency": "daily"}
    overnight = (await api.parse("明晚十一点到次日一点阅读"))["draft"]
    assert overnight["end"] == "2026-12-18T01:00:00+08:00"
    days = (await api.parse("每周一到周五早上八点跑步半小时，直到12月31日"))["draft"]
    assert days["repeat"] == dict(frequency="weekly", weekdays=[1, 2, 3, 4, 5], until="2026-12-31")
    assert days["start"] == "2026-12-17T08:00:00+08:00"


@pytest.mark.parametrize(
    "text",
    [
        "课间还有十分钟",
        "明天去开会",
        "下午三点到四点开会",
        "明天下午三点开会",
        "明天3点到4点开会",
        "明天15:00-14:00上课",
        "明天25:30读书半小时",
        "明天或后天14点到15点自习",
        "明天14点到15点",
        "明天14点开会0分钟",
        "明天14点开会1小时，16点读书半小时",
        "每月1号14:00到15:00开会",
        "每周一早上七点跑步半小时，持续三周",
        "每天晚上七点到八点阅读，直到寒假",
        "明天开始每周一晚上七点到八点阅读",
        "明天晚上七点到八点阅读，不要免打扰",
        "明天不想安排下午两点到三点开会",
        "明天上午9点到10点自习，提前十分钟提醒，提前二十分钟提醒",
        "明天早上八点到九点上课，地点待定",
        "每周一晚上7点到8点练琴，重复4次",
        "2026-02-30下午两点到四点开会",
        "今天早上八点到九点上课",
    ],
)
async def test_uncertainty_never_fills_a_draft(api, text):
    result = await api.parse(text)
    assert result["operation"] == "create" and result["clarify"]
    assert "draft" not in result and not api.calls


async def test_zone_and_dst(api):
    zone = {"timezone": "America/New_York", "now": "2026-03-07T12:00:00-05:00"}
    assert "clarify" in await api.parse("明天02:30到03:30读书", ctx=zone)
    draft = (await api.parse("明天08:30到09:30读书", ctx=zone))["draft"]
    assert draft["start"] == "2026-03-08T08:30:00-04:00"
    assert await api.parse("明天开会", ctx={"timezone": "unknown"}, status=422) == 14003


async def test_change_existing_only_via_exact_authorized_match(api):
    result = await api.parse("把明天的组会改到下午四点", read=True)
    assert result == dict(
        operation="update",
        event_id=ROW["id"],
        scope="single",
        draft=EVENT | {"start": "2026-12-17T16:00:00+08:00", "end": "2026-12-17T17:00:00+08:00"},
    )
    assert len(api.calls) == 2 and not api.model.called
    result = await api.parse("把明天的组会地点改为图书馆", read=True)
    assert result["draft"] == EVENT | {"location": "图书馆"}
    result = await api.parse("把明天的组会提醒改为提前十五分钟", read=True)
    assert result["draft"] == EVENT | {"reminder_minutes": 15}
    assert await api.parse("取消明天的组会", read=True) == dict(
        operation="delete", event_id="real-01", scope="single"
    )


@pytest.mark.parametrize(
    "word,scope",
    [("只取消这一次", "single"), ("取消这次及以后", "future"), ("取消全部", "all"), ("取消", None)],
)
async def test_repeated_scope(api, word, scope):
    api.events = [ROW | {"details": EVENT | {"repeat": {"frequency": "weekly"}}}]
    result = await api.parse(word + "明天的组会", read=True)
    if scope:
        assert result == {"operation": "delete", "event_id": "real-01", "scope": scope}
    else:
        assert result["clarify"] and "scope" not in result


async def test_missing_duplicate_and_unrelated_targets(api):
    assert "clarify" in await api.parse("取消明天的组会")
    assert "clarify" in await api.parse("删除id=xyz的日程", read=True)
    assert not api.calls
    for rows in [[], [ROW, ROW | {"id": "also"}], [ROW | {"details": EVENT | {"title": "班会"}}]]:
        api.events = rows
        result = await api.parse("删除明天的组会", read=True)
        assert result["clarify"] and "event_id" not in result


@pytest.mark.parametrize(
    "text",
    [
        "别取消明天的组会",
        "取消明天的组会提醒",
        "删除明天的AI组会",
        "只取消这次和全部明天的组会",
        "不要帮我删掉明天的组会",
        "取消明天的组会免打扰",
    ],
)
async def test_do_not_delete_by_substring(api, text):
    result = await api.parse(text, read=True)
    assert result["clarify"] and "event_id" not in result


async def test_range_and_revocation(api):
    assert await api.parse(" ", status=400) == 90001
    assert (
        await api.parse(
            "取消明天的组会",
            read=True,
            status=403,
            task={"tools": [READ], "end_date": "2026-12-16"},
        )
        == 20002
    )


@pytest.mark.parametrize(
    "ending",
    [
        "不打算开会",
        "不能开会",
        "不用再参加了",
        "没有课",
        "没安排",
        "我有空",
        "是空闲时间",
        "有什么安排",
        "原计划是开会",
        "会不会开会",
    ],
)
async def test_enhanced_statement_is_not_an_instruction(api, ending):
    result = await api.parse("明天下午三点到四点" + ending, read=True)
    assert set(result) == {"operation", "clarify"} and not api.calls


@pytest.mark.parametrize(
    "phrase,expected",
    [
        ("往后推半小时", "14:30"),
        ("推后十五分钟", "14:15"),
        ("往前移一刻钟", "13:45"),
        ("延迟到下午五点", "17:00"),
        ("推后到后天下午四点", "16:00"),
    ],
)
async def test_enhanced_more_relative_phrasing(api, phrase, expected):
    result = await api.parse("把明天的组会" + phrase, read=True)
    day = 18 if "后天" in phrase else 17
    assert result["draft"]["start"] == f"2026-12-{day}T{expected}:00+08:00"
    assert result["event_id"] == ROW["id"]


async def test_enhanced_cross_zone_delete_cannot_guess_occurrence(api):
    api.events = [ROW | {"details": EVENT | {"timezone": "America/New_York"}}]
    result = await api.parse("取消明天的组会", read=True)
    assert set(result) == {"operation", "clarify"}


@pytest.mark.parametrize(
    "text",
    [
        "明天14:00开会30分钟，提前1小时提醒，提前一刻钟提醒",
        "明天下午两点到三点上课，免打扰关闭",
        "明天上午十点到十一点开会，取消提醒",
    ],
)
async def test_enhanced_no_silent_unsupported_flags(api, text):
    result = await api.parse(text, read=True)
    assert "clarify" in result and not api.calls


async def test_enhanced_reminder_time_selector_and_combined_creation(api):
    result = await api.parse("把明天下午两点的组会提前五分钟提醒我", read=True)
    assert result["draft"] == EVENT | {"reminder_minutes": 5}
    result = await api.parse("明天下午两点到三点在教室开组会，提前10分钟提醒我，开启免打扰")
    assert result == dict(operation="create", draft=EVENT)
    result = await api.parse("把明天的组会改到后天同一时间", read=True)
    assert result["draft"]["start"] == "2026-12-18T14:00:00+08:00"
    assert (await api.parse("把明天的组会取消掉", read=True)) == dict(
        operation="delete", event_id="real-01", scope="single"
    )


@pytest.mark.parametrize(
    "text",
    [
        "明天下午两点到三点不需要开会",
        "明天下午两点到三点没课",
        "明天下午两点到三点不要开组会",
        "明天下午三点到四点不安排复习",
        "明天下午三点到四点先开组会，再去自习",
        "明天下午三点到四点复习，半小时后再开会",
        "半小时后再过20分钟开始自习一小时",
        "明天下午三点到四点复习，提前五分钟提醒我，取消班会",
        "取消这次全部明天的组会",
        "把明天的组会取消，改到后天",
    ],
)
async def test_enhanced_no_partial_draft_or_wrong_read(api, text):
    api.events = [ROW | {"details": EVENT | {"repeat": {"frequency": "daily"}}}]
    result = await api.parse(text, read=True)
    assert set(result) == {"operation", "clarify"}
    assert not api.calls


async def test_enhanced_fold_and_offset_durations(api):
    zone = {"timezone": "America/New_York", "now": "2026-10-31T08:00:00-04:00"}
    assert "clarify" in await api.parse("明天01:30到02:30读书", ctx=zone)
    zone["now"] = "2026-03-08T01:45:00-05:00"
    result = await api.parse("再过半小时开始读书一小时", ctx=zone)
    assert result["draft"]["start"] == "2026-03-08T03:15:00-04:00"
    assert result["draft"]["title"] == "读书"


async def test_enhanced_reminder_ambiguity_not_delete(api):
    result = await api.parse("取消明天的组会提醒", read=True)
    assert result["operation"] == "update" and "提醒" in result["clarify"]
    assert "event_id" not in result and not api.calls
    assert not api.calls
    api.events = 403
    assert await api.parse("取消明天的组会", read=True, status=403) == 20002
    api.available = False
    assert "clarify" in await api.parse("取消明天的组会", read=True)


@pytest.mark.parametrize(
    "text",
    [
        "明天下午三点到四点不用开会",
        "明天两点到三点不用开会了",
        "明天下午三点到四点不开会了",
        "明天下午三点到四点不再参加组会",
        "如果明天下午三点到四点开会",
        "明天下午三点到四点原本要开会",
        "明天下午三点到四点开会吗？",
        "别把明天的组会推迟十分钟",
        "明天的组会不要提前半小时",
        "半小时后开会一小时，再安排自习",
        "明天下午三点到四点开会，顺便添加读书",
        "明天下午三点到四点开会，提前10分钟提醒，提前5分钟提醒",
        "明天下午三点到四点开会，提前180小时提醒",
        "每周末上午九点跑步半小时",
        "明天下午三点到四点开会，地点待定",
    ],
)
async def test_enhanced_negative_or_ambiguous_request(api, text):
    result = await api.parse(text, read=True)
    assert result.get("clarify") and set(result) == {"operation", "clarify"}
    assert not api.calls and not api.model.called


@pytest.mark.parametrize(
    "text,day,start,end,title",
    [
        ("半小时后开始自习一小时", 16, "10:10", "11:10", "自习"),
        ("帮我安排45分钟后开始阅读，持续20分钟", 16, "10:25", "10:45", "阅读"),
        ("一个半小时后开会，持续半个小时", 16, "11:10", "11:40", "开会"),
        ("两天后下午三点到四点排练", 18, "15:00", "16:00", "排练"),
        ("明天下午三点一刻开会一小时十五分钟", 17, "15:15", "16:30", "开会"),
        ("后天上午九点到十点复习，开始时提醒我", 18, "09:00", "10:00", "复习"),
    ],
)
async def test_enhanced_relative_creation(api, text, day, start, end, title):
    draft = (await api.parse(text))["draft"]
    assert draft["title"] == title
    assert draft["start"] == f"2026-12-{day}T{start}:00+08:00"
    assert draft["end"] == f"2026-12-{day}T{end}:00+08:00"
    if "开始时提醒" in text:
        assert draft["reminder_minutes"] == 0


async def test_enhanced_relative_day_boundary(api):
    ctx = {"now": "2026-12-31T15:45:00Z"}
    result = await api.parse("三十分钟后开会一小时，提前一刻钟提醒我，期间免打扰", ctx=ctx)
    assert result["draft"] == dict(
        title="开会",
        start="2027-01-01T00:15:00+08:00",
        end="2027-01-01T01:15:00+08:00",
        timezone="Asia/Shanghai",
        reminder_minutes=15,
        mute_care=True,
    )


async def test_enhanced_weekday(api):
    result = await api.parse("每个工作日早上八点阅读半小时，提前5分钟提醒，直到12月31日")
    assert result["draft"]["repeat"] == {
        "frequency": "weekly",
        "weekdays": [1, 2, 3, 4, 5],
        "until": "2026-12-31",
    }
    assert result["draft"]["start"] == "2026-12-17T08:00:00+08:00"


@pytest.mark.parametrize(
    "text,start,end",
    [
        ("把明天的组会提前半小时", "17T13:30", "17T14:30"),
        ("明天下午两点的组会往后挪十五分钟", "17T14:15", "17T15:15"),
        ("明天的组会推迟一个半小时", "17T15:30", "17T16:30"),
        ("把明天的组会延后一天", "18T14:00", "18T15:00"),
        ("把明天的组会改到后天", "18T14:00", "18T15:00"),
        ("把明天的组会提前到上午十点", "17T10:00", "17T11:00"),
        ("把明天的组会延长20分钟", "17T14:00", "17T15:20"),
        ("明天的组会缩短一刻钟", "17T14:00", "17T14:45"),
    ],
)
async def test_enhanced_relative_changes(api, text, start, end):
    result = await api.parse(text, read=True)
    assert result == dict(
        operation="update",
        event_id=ROW["id"],
        scope="single",
        draft=EVENT | dict(start=f"2026-12-{start}:00+08:00", end=f"2026-12-{end}:00+08:00"),
    )
    assert len(api.calls) == 2 and not api.model.called


@pytest.mark.parametrize(
    "text,changes",
    [
        ("把明天的组会提醒改为提前半小时", {"reminder_minutes": 30}),
        ("明天的组会提前十五分钟提醒我", {"reminder_minutes": 15}),
        ("把明天的组会提醒改为开始时", {"reminder_minutes": 0}),
        ("把明天的组会免打扰关闭", {"mute_care": False}),
        (
            "把明天的组会改到下午四点，地点改为图书馆，提前5分钟提醒，关闭免打扰",
            dict(
                start="2026-12-17T16:00:00+08:00",
                end="2026-12-17T17:00:00+08:00",
                location="图书馆",
                reminder_minutes=5,
                mute_care=False,
            ),
        ),
    ],
)
async def test_enhanced_update_controls(api, text, changes):
    result = await api.parse(text, read=True)
    assert result == dict(
        operation="update", event_id=ROW["id"], scope="single", draft=EVENT | changes
    )


@pytest.mark.parametrize(
    "text", ["关闭明天的组会的提醒", "把明天的组会提醒关掉", "取消明天组会的提醒"]
)
async def test_enhanced_remove_reminder_is_not_deletion(api, text):
    result = await api.parse(text, read=True)
    assert result == dict(
        operation="update",
        event_id=ROW["id"],
        scope="single",
        draft={k: v for k, v in EVENT.items() if k != "reminder_minutes"},
    )


@pytest.mark.parametrize(
    "text",
    [
        "明天的组会提前0分钟",
        "明天的组会缩短一小时",
        "明天的组会提前两天",
        "把明天的组会提前半小时再推迟十分钟",
        "明天的组会改到下午四点，改到五点",
        "明天的组会地点改为图书馆，标题改为",
        "明天的组会提前10分钟提醒，提前15分钟提醒",
        "把明天的组会提前半小时，顺便取消班会",
    ],
)
async def test_enhanced_ambiguous_update_never_returns_partial_operation(api, text):
    result = await api.parse(text, read=True)
    assert "clarify" in result and "draft" not in result and "event_id" not in result


async def test_enhanced_exact_repeated_scope_and_clock(api):
    weekly = EVENT | {"repeat": {"frequency": "weekly", "weekdays": [4]}}
    api.events = [
        ROW | {"details": weekly},
        ROW
        | {
            "id": "other",
            "details": EVENT
            | dict(start="2026-12-17T17:00:00+08:00", end="2026-12-17T18:00:00+08:00"),
        },
    ]
    assert "clarify" in await api.parse("明天的组会提前半小时", read=True)
    assert "clarify" in await api.parse("明天下午两点的组会提前半小时", read=True)
    result = await api.parse("只把明天下午两点的组会这次提前半小时", read=True)
    assert result["event_id"] == ROW["id"] and result["scope"] == "single"
    assert "repeat" not in result["draft"] and "13:30" in result["draft"]["start"]
    assert (
        await api.parse(
            "明天的组会提前半小时",
            read=True,
            status=403,
            task={"tools": [READ], "end_date": "2026-12-16"},
        )
        == 20002
    )
