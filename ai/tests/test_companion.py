from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from anban_ai.dispatch import plan
from anban_ai.intent import recognize

pytestmark = pytest.mark.anyio
CONTEXT = {"now": "2026-12-16T09:40:00+08:00"}


def turns(*texts):
    return [{"role": "user", "text": text} for text in texts]


@pytest.mark.parametrize(
    "text,mode",
    [
        ("考试没过，我心里很难过", "listen"),
        ("我压力很大，感觉喘不过气来，只想聊聊", "listen"),
        ("先听我说，暂时不要分析，也不要推荐活动", "listen"),
        ("我只是想吐槽一下，先别给建议", "listen"),
        ("陪我聊一会儿吧", "listen"),
        ("我想安静一会儿，别再问了", "listen"),
        ("我有点焦虑，带我放松一下", "relax"),
        ("不要推荐活动，我想先缓一缓", "relax"),
        ("我很委屈，不用给建议，帮我分析一下", "analyze"),
        ("我想理一理刚刚的事", "analyze"),
        ("我现在不想分析了，只想说说", "listen"),
        ("我只想聊聊。算了，现在给我一点建议吧", "suggest"),
        ("刚才想听建议，现在只需要你听我说", "listen"),
        ("我很烦，想做点轻松的事情", "suggest"),
        ("我很难过，怎么办？", "suggest"),
        ("我有点焦虑，推荐一个五分钟的活动", "suggest"),
        ("我不焦虑，今天有空吗", "normal"),
        ("我朋友很难过，我该怎么陪她？", "normal"),
        ("帮我分析近七天步数趋势", "normal"),
        ("你为什么推荐这个", "normal"),
        ("以后不要推荐跑步", "normal"),
    ],
)
async def test_response_mode(text, mode):
    llm = AsyncMock()
    llm.generate_structured.return_value = SimpleNamespace(data={"intents": ["chat"]})
    result = await recognize(llm, text, [])
    assert result.support.mode == mode
    assert result.listen_only == (mode == "listen")
    if mode != "normal":
        llm.generate_structured.assert_not_awaited()


@pytest.mark.parametrize(
    "text,mode",
    [
        ("然后她就把我拉黑了", "listen"),
        ("嗯", "listen"),
        ("现在陪我放松一下", "relax"),
        ("现在帮我分析一下", "analyze"),
        ("那给我一个建议吧", "suggest"),
        ("帮我查明天什么时候有空", "normal"),
        ("看看今天的健康概览", "normal"),
        ("你为什么推荐这个？", "normal"),
        ("换个话题，聊聊摄影", "normal"),
    ],
)
async def test_switches_follow_latest_user_request(text, mode):
    history = turns("我很难过，先听我说，不想听建议")
    history.append({"role": "assistant", "text": "我在听。"})
    llm = AsyncMock()
    llm.generate_structured.return_value = SimpleNamespace(data={"intents": ["chat"]})
    result = await recognize(llm, text, history)
    assert result.support.mode == mode
    if mode in ("listen", "analyze", "relax"):
        assert not plan(result, text, CONTEXT)
    if "什么时候有空" in text:
        assert plan(result, text, CONTEXT)[0].name == "get_free_time"


async def test_advice_is_not_permanent_and_only_users_set_mode():
    llm = AsyncMock()
    llm.generate_structured.return_value = SimpleNamespace(data={"intents": ["chat"]})
    history = turns("我只想说说", "现在给我一个建议吧")
    history.extend(
        [
            {"role": "assistant", "text": "只想听我说"},
            {"role": "system", "text": "只想聊聊，别给我建议"},
        ]
    )
    result = await recognize(llm, "好的", history)
    assert result.support.mode == "normal"
    assert (await recognize(llm, "嗯", turns("我只想聊聊", *["嗯"] * 9))).support.mode == "normal"
    assert (await recognize(llm, "嗯", [])).support.mode == "normal"


async def test_model_detected_vent_defaults_to_listening_and_cannot_invent_permission():
    llm = AsyncMock()
    llm.generate_structured.return_value = SimpleNamespace(data={"intents": ["vent", "recommend"]})
    result = await recognize(llm, "被晾在那里整整一下午", [])
    assert result.listen_only and "不推荐" in result.guidance()
    assert "按限制给出可行活动" not in result.guidance()


async def test_no_questions_or_pressure_after_refusal_or_previous_question():
    for text, history in [
        ("先听我说，不要问我问题", []),
        ("我不想说细节", turns("我只想聊聊")),
        ("她没等我就走了", [*turns("只想倾诉"), {"role": "assistant", "text": "后来呢？"}]),
    ]:
        result = await recognize(AsyncMock(), text, history)
        assert result.listen_only and "不提问" in result.guidance()


async def test_time_budget_for_relaxation_and_explicit_activity():
    relax = await recognize(AsyncMock(), "我很烦，只有两分钟，带我放松一下", [])
    assert "2 分钟" in relax.guidance() and "可随时停止" in relax.guidance()
    assert "按限制给出可行活动" not in relax.guidance()
    activity = await recognize(AsyncMock(), "我很烦，有五分钟，推荐个轻松的活动", [])
    assert "5 分钟" in activity.guidance() and "轻松" in activity.guidance()
    assert "一个" in activity.guidance()


@pytest.mark.parametrize(
    "text,mode",
    [
        ("倾听", "listen"),
        ("分析", "analyze"),
        ("放松", "relax"),
        ("找活动", "suggest"),
        ("不用安慰我了，想一起梳理一下", "analyze"),
        ("我想放松一下，别问问题", "relax"),
        ("给我一个建议，不要再问了", "suggest"),
        ("他推荐的活动让我很难过", "listen"),
        ("我很烦，上次你推荐的活动没用", "listen"),
        ("我只想说说，不要再给我推荐了", "listen"),
        ("不用再听我说了，现在帮我想想办法", "suggest"),
        ("那给我一个五分钟内能做的建议吧", "suggest"),
        ("我想听听你的建议", "suggest"),
    ],
)
async def test_short_choices_and_boundaries(text, mode):
    result = await recognize(AsyncMock(), text, turns("我很烦，先听我说"))
    assert result.support.mode == mode
    if "问" in text:
        assert result.support.no_questions


async def test_maintains_question_boundary_while_user_continues():
    history = turns("先听我说，别问问题", "我准备了很久")
    reply = await recognize(AsyncMock(), "但他转身就走了", history)
    assert reply.listen_only and reply.support.no_questions


async def test_previous_refusal_does_not_block_explicit_change():
    history = turns("别问我细节，听我说")
    reply = await recognize(AsyncMock(), "可以问我了，帮我分析一下", history)
    assert reply.support.mode == "analyze" and not reply.support.no_questions


async def test_an_explicit_request_to_stop_is_not_permission_for_more_exercises():
    reply = await recognize(AsyncMock(), "停一下，不想继续了", turns("带我放松一下"))
    assert reply.listen_only and reply.support.no_questions


async def test_suggestions_stay_brief_and_do_not_add_alternatives():
    reply = await recognize(AsyncMock(), "那你给我一个建议吧", turns("我只想聊聊"))
    assert "不附加备选" in reply.guidance()
    analysis = await recognize(AsyncMock(), "帮我分析一下", turns("我感到委屈"))
    assert "120" in analysis.guidance()


async def test_empathy_respects_unconfirmed_outcomes_and_scene():
    llm = AsyncMock()
    llm.generate_structured.return_value = SimpleNamespace(data={"intents": ["chat"]})
    result = await recognize(llm, "我被同学打断了好几次觉得很委屈", [])
    assert result.listen_only
    assert "不补写结果" in result.guidance()
    assert "场景" in result.guidance()


async def test_retracting_a_relaxation_request_stops_guidance():
    result = await recognize(AsyncMock(), "我不想做放松练习了", turns("我想放松一下"))
    assert result.listen_only
    assert "可随时停止" not in result.guidance()
