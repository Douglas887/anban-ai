"""Verify free text accompanying a recommendation before any of it reaches SSE."""

import re

from ..health_reply import MEASUREMENT
from .constraints import UNSUPPORTED, Requirements
from .features import clean, describe, duration_seconds

_UNVERIFIED = "目前无法确认有符合这些条件的活动。你想保留哪些限制？"


def unmatched_activity(needs: Requirements, *, ask: bool) -> str:
    """Explain the outstanding constraint without guessing why a candidate was rejected."""
    if "*" in needs.excluded.materials:
        detail = "无需工具"
        question = "你愿意只放宽工具限制吗？"
    elif needs.excluded.materials:
        detail = "能避开你排除的用品"
        question = "你手边有哪些可以用的物品？"
    elif "classroom" in needs.required.places:
        detail = "能在教室完成"
        question = "地点可以放宽到其他室内空间吗？"
    elif needs.required.places or needs.excluded.places:
        detail = "符合地点要求"
        question = "地点可以调整吗？"
    elif needs.required.intensities or needs.excluded.intensities:
        detail = "符合强度要求"
        question = "你愿意调整强度限制吗？"
    elif needs.minutes:
        detail = f"能在{needs.minutes}分钟内完成"
        question = "你最多能留出几分钟？"
    else:
        detail = "符合当前条件"
        question = "你想留出几分钟？"
    return f"暂时无法确认有{detail}且满足其他要求的活动。" + (question if ask else "")


def neutral_opening(text: str) -> bool:
    """Only release a short non-factual opener; hold the remaining chunks together."""
    token = clean(text).rstrip(",。!、…")
    if not re.fullmatch(r"[\u4e00-\u9fff]{1,2}", token):
        return False
    if re.search(r"[你您他她去在到有没不已曾每刚步零一二两三四五六七八九十百千万半]", token):
        return False
    features = describe(token, "")
    return not (
        MEASUREMENT.search(token)
        or UNSUPPORTED.search(token)
        or features.topics
        or features.places
        or features.materials
        or features.intensities
        or features.social
    )


def checked_text(text: str, needs: Requirements, has_cards: bool) -> str:
    content = clean(text)
    if UNSUPPORTED.search(content) or re.search(
        r"你.{0,8}(?:心情|情绪|焦虑|抑郁|压力大|很累)", content
    ):
        return _UNVERIFIED if not has_cards else ""
    seconds = duration_seconds(content)
    features = describe(content, "")
    if has_cards:
        # On mixed turns the model answers only the other question.
        if features.topics or re.search("推荐|建议你|可以试试", content):
            return ""
    elif (
        seconds is None
        or (needs.minutes is not None and sum(seconds) > needs.minutes * 60)
        or not needs.allows(content, features)
    ):
        return _UNVERIFIED
    return text
