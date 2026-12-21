"""Verify free text accompanying a recommendation before any of it reaches SSE."""

import re
from datetime import datetime

from ..dispatch import METRICS, health_day
from ..state import TurnState, overview
from .constraints import UNSUPPORTED, Requirements
from .features import clean, describe, duration_seconds

_MEASUREMENT = re.compile(r"心率|步数|血压|睡眠|手环|穿戴|设备|活动时长|\d\s*(?:步|次/分|bpm)")
_UNVERIFIED = "目前无法确认有符合这些条件的活动。你想保留哪些限制？"
_UNITS = {
    "steps": "步",
    "heart_rate": "次/分",
    "sleep_duration": "分钟",
    "activity_duration": "分钟",
}


def neutral_opening(text: str) -> bool:
    """Only release a short non-factual opener; hold the remaining chunks together."""
    token = clean(text).rstrip(",。!、…")
    if not re.fullmatch(r"[\u4e00-\u9fff]{1,2}", token):
        return False
    if re.search(r"[你您他她去在到有没不已曾每刚步零一二两三四五六七八九十百千万半]", token):
        return False
    features = describe(token, "")
    return not (
        _MEASUREMENT.search(token)
        or UNSUPPORTED.search(token)
        or features.topics
        or features.places
        or features.materials
        or features.intensities
        or features.social
    )


def _measurements(question: str, context: dict, evidence: dict) -> str:
    """Rebuild metric statements only from the same calibrated sources as chat."""
    now = datetime.fromisoformat(context["now"])
    day = health_day(question, now.date())
    if not day or TurnState.parse(question).disputed:
        return ""
    health = context.get("health")
    data = overview(health, now) if health else evidence.get("健康概览")
    rows = data["values"] if isinstance(data, dict) and data["day"] == day else []
    results = []
    for label, metric in METRICS.items():
        if label not in question and "健康概览" not in question:
            continue
        candidates = [r for r in rows if r["metric"] == metric]
        trend = evidence.get(label)
        if not candidates and isinstance(trend, dict) and trend.get("metric") == metric:
            candidates = [r for r in trend["points"] if r["day"] == day]
        if len(candidates) != 1 or candidates[0]["status"] != "available":
            continue
        row = candidates[0]
        source = row.get("source", "")
        if not re.fullmatch(r"[\w .-]{1,32}", source):
            source = "授权记录"
        results.append(f"{day} 的{label}记录为{row['value']}{_UNITS[metric]}（来源为{source}）。")
    return "".join(results)


def checked_text(
    text: str, needs: Requirements, question: str, context: dict, evidence: dict, has_cards: bool
) -> str:
    content = clean(text)
    if _MEASUREMENT.search(content) or (
        _MEASUREMENT.search(question) and re.search(r"\d|心情|情绪|疲惫|焦虑", content)
    ):
        verified = _measurements(question, context, evidence)
        return verified or "没有足够的有效记录来确认这项健康数据。"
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
