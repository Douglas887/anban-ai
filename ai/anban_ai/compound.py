"""Compose independent read results without asking the model to reconstruct facts."""

import re
from datetime import datetime

from .dispatch import BUDGET_EXHAUSTED
from .growth import timing_text
from .health_reply import asks_for_measurements, health_reply
from .intent import ACTION_REVIEW, GOALS, INTEREST_REVIEW, PROGRESS, RECALL, Decision
from .memory import PRIVATE
from .state import TurnState, local_now


def _slots(data: object, context: dict) -> str:
    if not isinstance(data, list):
        if isinstance(data, str) and "时间范围" in data:
            return "想查哪一天的空档？"
        return "暂时无法确认空档。"
    if not data:
        return "没有查到符合条件的空档。"
    tz = local_now(context).tzinfo
    windows = []
    for item in data[:3]:
        start, end = (datetime.fromisoformat(item[key]).astimezone(tz) for key in ("start", "end"))
        finish = end.strftime("%H:%M" if end.date() == start.date() else "%Y-%m-%d %H:%M")
        windows.append(f"{start:%Y-%m-%d %H:%M} 至 {finish}")
    return "可选空档有" + "、".join(windows) + "。"


def _growth(data: object) -> str:
    if not isinstance(data, dict):
        return "暂时无法确认成长统计。"
    return (
        f"成长统计显示，已完成活动{data['completed']}次，"
        f"{timing_text(data['completed'], data['duration_seconds'])}，"
        f"活跃{data['active_days']}天，涉及{data['categories']}类活动，获得{data['badges']}枚徽章。"
    )


def _preferences(context: dict, evidence: dict) -> str:
    data = evidence.get("兴趣偏好")
    names = context.get("preferences")
    if isinstance(data, dict):
        names = data["interests"]
    if not isinstance(names, list):
        return "暂时无法确认兴趣偏好。"
    labels = [s for s in names if re.fullmatch(r"[\w ·-]{1,24}", s)]
    if not labels:
        return "当前没有可展示的兴趣偏好。"
    return "可参考的兴趣有" + "、".join(labels[:5]) + "。"


def combined_answer(
    decision: Decision,
    request: str,
    context: dict,
    evidence: dict,
    state: TurnState,
    *,
    cards: bool,
    clarification: str,
    explanation: str,
    review: str = "",
) -> str:
    """Return an empty string when the existing conversational path should handle the turn."""
    if decision.support.conversation_only:
        return ""
    recall = bool(RECALL.search(request) or INTEREST_REVIEW.search(request))
    growth = "成长统计" in evidence or (
        bool(PROGRESS.search(request)) and "行动记录" not in evidence
    )
    goals = GOALS.search(request) and (
        not cards
        or re.search(r"目标(?:是什么|有哪些|有哪几)|(?:看看|查看|查询).{0,6}目标", request)
    )
    actions = "行动记录" in evidence or bool(ACTION_REVIEW.search(request))
    free = decision.free_time and "空档" in evidence
    health = asks_for_measurements(request)
    preferences = bool(re.search(r"(?:查|看看).{0,6}(?:偏好|兴趣|喜好)|我的偏好是什么", request))
    scene = "当前场景" in evidence
    missing = [label for label, data in evidence.items() if data == BUDGET_EXHAUSTED]
    if not (
        recall
        or growth
        or goals
        or actions
        or explanation
        or missing
        or sum((growth, free, health, preferences, scene)) > 1
        or (cards and (free or growth or preferences or scene))
        or (clarification and (free or growth or health or scene))
    ):
        return ""
    answers = [explanation]
    if recall and "体验回顾" not in missing:
        answers.append(review)
    if health:
        facts, _ = health_reply(
            "", request, context, evidence, state, conversation_only=False, mixed_request=True
        )
        answers.append(facts)
    if free and "空档" not in missing:
        answers.append(_slots(evidence["空档"], context))
    if growth and "成长统计" not in missing:
        answers.append(_growth(evidence.get("成长统计")))
    if goals and "兴趣偏好" not in missing:
        data = evidence.get("兴趣偏好")
        names = data["goals"] if isinstance(data, dict) else []
        names = [
            s
            for s in names
            if re.fullmatch(r"[\w ·-]{2,24}", s) and not PRIVATE.search(s.casefold())
        ]
        answers.append(
            "当前成长目标包括" + "、".join(names[:5]) + "。"
            if names
            else "暂时没有可核对的成长目标。"
        )
    if actions and "行动记录" not in missing:
        value = evidence.get("行动记录", "未获取")
        if value.startswith("时间范围"):
            answers.append("你想回顾哪一天或哪段时间的行动记录？")
        elif value.startswith("未获取"):
            answers.append("暂时无法确认这段时间的行动记录。")
        else:
            answers.append(value)
    if preferences and not recall and "兴趣偏好" not in missing:
        answers.append(_preferences(context, evidence))
    if scene and "当前场景" not in missing:
        snapshot = evidence["当前场景"]
        if isinstance(snapshot, dict) and (
            "until" not in snapshot
            or datetime.fromisoformat(snapshot["until"]) > local_now(context)
        ):
            answers.append("当前已开启免打扰。" if snapshot["muted"] else "当前未开启免打扰。")
        else:
            answers.append("暂时无法确认免打扰状态。")
    if missing:
        answers.append(BUDGET_EXHAUSTED + "，未查询" + "、".join(missing) + "。")
    answers.append(clarification)
    return "".join(answers)
