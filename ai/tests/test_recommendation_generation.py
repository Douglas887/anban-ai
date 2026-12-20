import asyncio
import json
from copy import deepcopy
from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from anban_ai.errors import ServiceError
from anban_ai.llm.errors import ModelError
from anban_ai.llm.structured import StructuredOutput
from anban_ai.recommendation.generation import personalize
from anban_ai.security import TaskGrant

pytestmark = pytest.mark.anyio

PHOTO = {
    "title": "窗边摄影",
    "instructions": "独自在教室窗边用手机拍摄课桌上的光影。",
    "duration_minutes": 3,
    "direction": "familiar",
    "category_id": "private-category",
    "scene": "教室",
    "materials": ["手机"],
    "intensity": "low",
    "rationale": "这项活动需要3分钟，符合你给出的时间。",
}
WALK = {
    "title": "散步",
    "instructions": "去操场慢走一圈。",
    "duration_minutes": 5,
    "direction": "related",
    "category_id": "private-category-2",
    "rationale": "符合你本轮的兴趣方向。",
}
PHOTO_EDIT = {
    "index": 0,
    "instructions": "你可以独自在教室窗边，用手机拍下课桌上的光影。",
    "rationale": "只需三分钟，正好符合你给出的时间。",
}
WALK_EDIT = {
    "index": 1,
    "instructions": "不妨去操场慢走一圈吧。",
    "rationale": "这项活动符合你本轮的兴趣方向。",
}


@pytest.fixture
def grant():
    return TaskGrant(
        token="private-grant",
        sub="private-student",
        task_id="private-task",
        exp=int(time()) + 60,
        grant_version=1,
        tools=[],
    )


def model(*items):
    return AsyncMock(
        generate_structured=AsyncMock(return_value=SimpleNamespace(data={"items": list(items)}))
    )


async def generate(llm, grant, activities=None):
    return await personalize(
        llm, [PHOTO, WALK] if activities is None else activities, grant, grant.task_id
    )


@pytest.mark.parametrize("mode", ["json_object", "json_schema", "prompt"])
async def test_one_minimal_batch_preserves_rank_and_locked_fields(grant, mode):
    activities = deepcopy([PHOTO, WALK, PHOTO | {"title": "光影"}, WALK | {"title": "第四个活动"}])
    original = deepcopy(activities)
    llm = model(WALK_EDIT, PHOTO_EDIT, WALK_EDIT | {"index": 3})
    result = await generate(llm, grant, activities)
    assert activities == original
    for i, edit in enumerate([PHOTO_EDIT, WALK_EDIT]):
        original[i].update(instructions=edit["instructions"], rationale=edit["rationale"])
    assert result == original
    llm.generate_structured.assert_awaited_once()
    messages, schema = llm.generate_structured.await_args.args
    assert "private-" not in str(messages) and "第四个活动" not in str(messages)
    items = json.loads(messages[-1]["content"])["items"]
    assert [row["index"] for row in items] == [0, 1, 2]
    assert items[0]["rationale"] == PHOTO["rationale"]
    # The real adapter must let a single tampered item reach per-item validation.
    answer = {"items": [PHOTO_EDIT | {"title": "篡改"}, {"index": 2, "rationale": None}, WALK_EDIT]}
    assert StructuredOutput(schema, mode).parse(json.dumps(answer)) == answer


async def test_preserve_time_budget_even_when_activity_is_shorter(grant):
    photo = PHOTO | {"rationale": "符合你偏好的室内场景。可在5分钟的时限内完成。"}
    edit = PHOTO_EDIT | {"rationale": "五分钟内就能完成，也符合你偏好的室内场景。"}
    [result] = await generate(model(edit), grant, [photo])
    assert result["duration_minutes"] == 3
    assert result["rationale"] == edit["rationale"]


async def test_grounded_edit_can_rephrase_solo_and_place(grant):
    photo = PHOTO | {"instructions": "在教室独自用手机拍摄课桌上的光影。"}
    edit = PHOTO_EDIT | {"instructions": "一个人在教室里，用手机拍下课桌上的光影。"}
    [result] = await generate(model(edit), grant, [photo])
    assert result["instructions"] == edit["instructions"]


@pytest.mark.parametrize(
    "change",
    [
        {"title": "替换"},
        {"duration_minutes": 3},
        {"category_id": "different"},
        {"instructions": " "},
        {"instructions": None},
        {"instructions": "去操场慢走一圈。"},
        {"instructions": "独自在教室窗边用手机拍摄课桌上的光影，再折一只纸鹤。"},
        {"instructions": "和同学一起在教室窗边用手机拍摄课桌上的光影。"},
        {"instructions": "独自在教室窗边用相机拍摄课桌上的光影。"},
        {"instructions": "独自在室外用手机拍摄课桌上的光影。"},
        {"instructions": "独自在教室窗边用手机拍摄课桌上的光影，然后高强度跑步。"},
        {"instructions": "花五分钟独自在教室窗边用手机拍摄课桌上的光影。"},
        {"rationale": "只需4分钟，符合你给出的时间。"},
        {"rationale": "只需99999分钟，符合你给出的时间。"},
        {"rationale": "只需分钟，符合你给出的时间。"},
        {"rationale": "你一直喜欢摄影，最近睡眠不足，适合放松。"},
        {"rationale": "这项活动需要3分钟，符合你给出的时间。上次你说很喜欢。"},
        {"rationale": "符合你本轮的兴趣方向。"},
        {"rationale": ""},
    ],
)
async def test_invalid_edit_falls_back_independently(grant, change):
    result = await generate(model(PHOTO_EDIT | change, WALK_EDIT), grant)
    assert result[0] == PHOTO
    assert result[1]["instructions"] == WALK_EDIT["instructions"]


async def test_duplicate_unknown_and_malformed_edits_cannot_override_a_selection(grant):
    llm = model(PHOTO_EDIT, PHOTO_EDIT, WALK_EDIT, None, {"index": True}, {"index": -1})
    result = await generate(llm, grant)
    assert result[0] == PHOTO
    assert result[1]["instructions"] == WALK_EDIT["instructions"]


async def test_empty_selection_skips_model(grant):
    llm = model()
    assert await generate(llm, grant, []) == []
    llm.generate_structured.assert_not_awaited()


async def test_oversized_activity_keeps_original_without_truncating_facts(grant):
    llm = model()
    activities = [PHOTO | {"instructions": "拍摄窗外" * 4000}]
    assert await generate(llm, grant, activities) == activities
    llm.generate_structured.assert_not_awaited()


@pytest.mark.parametrize(
    "failure", [ModelError("invalid_output"), ModelError("timeout"), TimeoutError()]
)
async def test_model_errors_preserve_originals(grant, failure):
    llm = model()
    llm.generate_structured.side_effect = failure
    assert await generate(llm, grant) == [PHOTO, WALK]


async def test_cancellation_propagates(grant):
    llm = model()
    llm.generate_structured.side_effect = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await generate(llm, grant)


async def test_expired_grant_prevents_model_call(grant):
    llm = model()
    with pytest.raises(ServiceError) as denied:
        await generate(llm, grant.model_copy(update={"exp": 0}))
    assert denied.value.status == 403
    llm.generate_structured.assert_not_awaited()


async def test_grant_deadline_cancels_in_flight_request(grant, monkeypatch):
    monkeypatch.setattr("anban_ai.recommendation.generation.time", lambda: grant.exp)
    cancelled = asyncio.Event()

    async def wait(*args, **kwargs):
        try:
            await asyncio.sleep(0)
        finally:
            cancelled.set()

    llm = model()
    llm.generate_structured.side_effect = wait
    with pytest.raises(ServiceError) as denied:
        await generate(llm, grant)
    assert denied.value.status == 403 and cancelled.is_set()


@pytest.mark.parametrize("fail", [False, True])
async def test_expiry_during_generation_also_blocks_fallback(grant, monkeypatch, fail):
    async def expire(*args, **kwargs):
        monkeypatch.setattr("anban_ai.security.time", lambda: grant.exp)
        if fail:
            raise ModelError("timeout")
        return SimpleNamespace(data={"items": [PHOTO_EDIT]})

    llm = model()
    llm.generate_structured.side_effect = expire
    with pytest.raises(ServiceError) as denied:
        await generate(llm, grant)
    assert denied.value.status == 403


async def test_budget_and_duration_cannot_trade_places(grant):
    original = PHOTO | {"rationale": "预计用时3分钟。在5分钟的时限内可以完成。"}
    edit = PHOTO_EDIT | {"rationale": "在3分钟的时限内可以完成。预计用时5分钟。"}
    assert await generate(model(edit), grant, [original]) == [original]
