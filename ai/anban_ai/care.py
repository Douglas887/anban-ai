"""API11 proactive care. The backend owns delivery, limits and deduplication."""

import asyncio
import json
import re
from dataclasses import dataclass
from datetime import datetime
from time import monotonic
from uuid import uuid4

from .errors import ServiceError, bad_request, denied
from .llm.client import LLMClient
from .llm.errors import ModelError
from .memory import ALIASES, active_memories
from .schedules import timezone_for
from .security import TaskGrant
from .state import overview
from .tools import ToolsClient

# API11 leaves both fields open. Only these positive codes may enter generation.
TRIGGERS = {
    "class_break": "break_check_in",
    "health_update": "health_check_in",
    "data_update": "health_check_in",
    "action_expected_end": "action_follow_up",
    "action_due": "action_follow_up",
}
SCENE_TOOL = "get_current_scene"
HEALTH_TOOL = "get_health_overview"
MIN_WINDOW_SECONDS = 120
DECLINE = re.compile(
    r"(?:别|不想|不要|不需要|不用|不希望|不接受|不喜欢|禁止|关闭|停止|暂停|拒绝|取消|请勿)"
    r".{0,8}(?:打扰|提醒|推送|关怀|发消息|联系我)|免打扰|想安静|勿扰"
)


def _preferences(context: dict, now: datetime, *, interests_only: bool = False) -> list[str]:
    memories = active_memories(context.get("memories", []), now)
    if interests_only:
        memories = [m for m in memories if m["category"] == "interest"]
    return [*context.get("preferences", []), *(m["content"] for m in memories)]


def _interest(preferences: list[str]) -> str | None:
    # Never send arbitrary preference text to the model. A negative wins over an
    # older positive even when one uses an alias (e.g. 拍照 / 摄影).
    interests = []
    excluded = set()
    for value in preferences:
        text = value.strip().rstrip("。")
        if re.search("不|别|讨厌|拒绝", text):
            excluded.update(topic for word, topic in ALIASES.items() if word in text)
            continue
        name = re.sub(r"^(?:课间)?(?:我)?(?:喜欢|偏好|爱好是|兴趣是)?", "", text)
        if name in ALIASES:
            interests.append(ALIASES[name])
    return next((topic for topic in interests if topic not in excluded), None)


def _fresh_update(health: dict | None, now: datetime) -> bool:
    if not health or health["day"] != now.date().isoformat():
        return False
    for item in overview(health, now)["values"]:
        timestamp = item.get("synced_at") or item.get("measured_at")
        if item["status"] == "available" and timestamp and item["source"].strip():
            if datetime.fromisoformat(timestamp).astimezone(now.tzinfo).date() == now.date():
                return True
    return False


@dataclass
class Assessment:
    reason: str
    now: datetime
    started: float
    deadline: float | None = None

    def current_time(self) -> datetime:
        return datetime.fromtimestamp(
            self.now.timestamp() + (monotonic() - self.started), self.now.tzinfo
        )

    def check_scene(self, scene: dict) -> str | None:
        if scene["muted"]:
            return "muted"
        kind = scene["scene"]
        if kind in {"in_class", "exam", "self_study", "personal_event"}:
            return "busy"
        if kind == "unknown":
            return "scene_unknown"
        if self.reason == "break_check_in" and kind != "class_break":
            return "scene_mismatch"
        if "until" in scene:
            remaining = datetime.fromisoformat(scene["until"]).timestamp() - self.now.timestamp()
            # Never extend the original window with a later tool result.
            end = self.started + remaining
            self.deadline = min(self.deadline, end) if self.deadline is not None else end
        return self.check_window()

    def check_window(self) -> str | None:
        if self.deadline is not None:
            remaining = self.deadline - monotonic()
            if remaining <= 0:
                return "scene_expired"
            if remaining < MIN_WINDOW_SECONDS:
                return "window_too_short"
        return None

    async def skip_reason(
        self, context: dict, grant: TaskGrant, tools: ToolsClient | None, *, generating: bool
    ) -> str | None:
        if any(DECLINE.search(text) for text in _preferences(context, self.now)):
            return "declined"
        scene = context.get("scene")
        if scene and (stop := self.check_scene(scene)):
            return stop

        available = set(context["tools"]) if tools else set()
        read_scene = SCENE_TOOL in available and (not scene or generating)
        if not scene and not read_scene:
            return "scene_unknown"

        health = context.get("health")
        read_health = False
        day = self.now.date().isoformat()
        if self.reason == "health_check_in" and not health:
            if HEALTH_TOOL not in available or not grant.metrics:
                return "insufficient_data"
            grant.check_range({"date": day})
            read_health = True

        if tools and (read_scene or read_health):
            discovered = {tool["name"] for tool in await tools.discover()}
            if read_scene:
                if SCENE_TOOL not in discovered:
                    raise denied()
                current = await tools.invoke(SCENE_TOOL, uuid4().hex, {})
                if stop := self.check_scene(current):
                    return stop
            if read_health:
                if HEALTH_TOOL not in discovered:
                    raise denied()
                health = await tools.invoke(HEALTH_TOOL, uuid4().hex, {"date": day})

        if self.reason == "health_check_in" and not _fresh_update(health, self.current_time()):
            return "insufficient_data"
        return self.check_window()


def _assessment(reason: str, context: dict) -> Assessment:
    now = datetime.fromisoformat(context["now"]).astimezone(timezone_for(context["timezone"]))
    return Assessment(reason, now, monotonic())


async def evaluate(
    context: dict, trigger: str, grant: TaskGrant, tools: ToolsClient | None
) -> dict:
    trigger = trigger.strip()
    if not trigger:
        raise bad_request()
    reason = TRIGGERS.get(trigger)
    if not reason:
        return {"send": False, "reason_code": "unsupported_trigger"}
    assessment = _assessment(reason, context)
    stop = await assessment.skip_reason(context, grant, tools, generating=False)
    return {"send": stop is None, "reason_code": stop or reason}


# Composing two short clauses from a reason-specific vocabulary keeps an
# unsolicited message free of diagnoses, activity claims, identifiers and links.
OPENINGS = {
    "break_check_in": ["课间好呀。", "课间也可以什么都不安排。", "课间先按自己的节奏来。"],
    "health_check_in": ["来和你打声招呼。", "想来问候你一下。", "给自己留一点喘息的空间吧。"],
    "action_follow_up": ["刚才的安排还顺利吗？", "想听听你对这次安排的感受。", "不用赶进度。"],
}
INVITATIONS = {
    "break_check_in": ["如果方便，要不要聊一会儿？", "想歇一会儿也好，不用回复。"],
    "health_check_in": ["想聊聊此刻的感受吗？", "如果愿意，可以和我说说近况。", "忙的话不用回。"],
    "action_follow_up": ["愿意的话，聊聊哪里合适、哪里想改。", "没开始也没关系，想聊的时候我在。"],
}


async def _compose(llm: LLMClient, reason: str, interest: str | None) -> str:
    invitations = list(INVITATIONS[reason])
    if interest:
        invitations[:0] = [f"如果有空，想聊聊{interest}吗？", f"想聊{interest}的话，我在。"]
    schema = {
        "type": "object",
        "properties": {
            "opening": {"type": "string", "enum": OPENINGS[reason]},
            "invitation": {"type": "string", "enum": invitations},
        },
        "required": ["opening", "invitation"],
        "additionalProperties": False,
    }
    messages = [
        {
            "role": "system",
            "content": (
                "为学生写一条简短、自然、不施压的中文关怀消息。只从给定选项组合两句，返回 JSON。"
                "避免连续提问，不假设对方空闲、健康状况或已完成行动。有兴趣话题时优先自然地提及。"
            ),
        },
        {
            "role": "user",
            "content": json.dumps({"reason": reason, "interest": interest}, ensure_ascii=False),
        },
    ]
    result = await llm.generate_structured(messages, schema, max_tokens=1024)
    data = result.data
    if (
        not isinstance(data, dict)
        or data.keys() != schema["properties"].keys()
        or any(data[k] not in spec["enum"] for k, spec in schema["properties"].items())
    ):
        raise ModelError("invalid_output")
    return data["opening"] + data["invitation"]


def _changed() -> ServiceError:
    # A successful generate response must contain at least one real block.
    return ServiceError(409, 90004, "关怀条件已变化，请停止本次生成并重新评估")


async def generate(
    llm: LLMClient, context: dict, reason: str, grant: TaskGrant, tools: ToolsClient | None
) -> dict:
    if reason not in TRIGGERS.values():
        raise bad_request()
    assessment = _assessment(reason, context)
    if await assessment.skip_reason(context, grant, tools, generating=True):
        raise _changed()
    interest = None
    if reason == "break_check_in":
        interest = _interest(_preferences(context, assessment.current_time(), interests_only=True))
    grant.check(context["task_id"], [])
    budget = None
    if assessment.deadline is not None:
        budget = assessment.deadline - monotonic() - MIN_WINDOW_SECONDS
    try:
        async with asyncio.timeout(budget):
            text = await _compose(llm, reason, interest)
    except TimeoutError:
        raise _changed() from None
    if assessment.check_window():
        raise _changed()
    current = assessment.current_time()
    if reason == "health_check_in" and current.date() != assessment.now.date():
        raise _changed()
    if interest and interest != _interest(_preferences(context, current, interests_only=True)):
        raise _changed()
    return {"blocks": [{"block_id": "text_1", "type": "text", "data": {"text": text}}]}
