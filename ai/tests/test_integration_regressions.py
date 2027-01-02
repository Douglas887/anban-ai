from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from anban_ai.compound import _growth
from anban_ai.feedback import analyze
from anban_ai.growth import action_summary
from anban_ai.previews import prepare_preview
from anban_ai.recommendation.session import resolve

CTX = {"now": "2027-01-01T12:00:00+08:00"}


@pytest.mark.anyio
async def test_reading_feedback_needs_permission():
    entry = {
        "text": "我一直喜欢在教室里独自安静地看书，以后请优先推荐室内阅读。",
        "allow_personalization": True,
    }
    result = await analyze(None, CTX, {"entry": entry})
    assert result == {
        "class": "preference",
        "suggestion": {"category": "interest", "content": "喜欢室内阅读"},
    }
    entry["allow_personalization"] = False
    assert "suggestion" not in await analyze(None, CTX, {"entry": entry})


@pytest.mark.anyio
async def test_nickname_preview_only():
    tools = AsyncMock()
    op = "preview_profile_update"
    tools.discover.return_value = [{"name": op}]
    tools.invoke.return_value = {"operation": op, "preview_id": "preview"}
    ctx = {"tools": [op]}
    for text in ("帮我把昵称改成小云朵", "请把我的昵称改为小云朵"):
        _, cards = await prepare_preview(ctx, text, None, tools)
        assert cards and tools.invoke.await_args.args[2] == {"profile": {"nickname": "小云朵"}}
    assert not (await prepare_preview(ctx, "不要把昵称改成小云朵", None, tools))[1]
    assert tools.invoke.await_count == 2


@pytest.mark.parametrize("release", ["地点和强度都不限", "强度、地点都行"])
def test_release_only_requested_limits(release):
    old = "只有5分钟，留在教室里，低强度，不用手机"
    before = resolve({"description": old}, CTX, [])
    assert before.required.places and before.required.intensities
    after = resolve({"description": release}, CTX, [old])
    assert not after.required.places and not after.required.intensities
    assert after.minutes == 5 and after.excluded.materials == before.excluded.materials


def test_release_respects_explicit_refusal_and_single_change():
    old = ["只有5分钟，留在教室里，低强度，想摄影"]
    new = "今天不想拍照了，地点和强度都不限，给我推荐一个5分钟内能做的活动。"
    req = resolve({"description": new}, CTX, old)
    assert not req.required.places and not req.required.intensities
    assert req.minutes == 5 and req.excluded.topics
    req = resolve({"description": "地点不限"}, CTX, old)
    assert not req.required.places and req.required.intensities


def test_quick_completion_does_not_imply_planned_time():
    grant = SimpleNamespace(start_date=None, end_date=None)
    page = {
        "items": [{"id": "a", "version": 1, "status": "completed", "elapsed_seconds": 0}],
        "has_more": False,
    }
    text = action_summary(page, CTX | {"timezone": "Asia/Shanghai"}, grant, None)
    total = _growth(dict(completed=1, duration_seconds=0, active_days=1, categories=1, badges=0))
    for answer in (text, total):
        assert "1次" in answer and "未计时" in answer and "不足1秒" in answer
    page["items"][0]["elapsed_seconds"] = 10
    assert "累计10秒" in action_summary(page, CTX | {"timezone": "Asia/Shanghai"}, grant, None)
