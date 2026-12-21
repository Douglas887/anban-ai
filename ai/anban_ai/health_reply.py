"""Render measurement statements from calibrated API11 and API12 evidence."""

import re
from datetime import datetime

from .dispatch import COMPARE, METRICS, health_day, health_questions, requested_metrics
from .state import TurnState, local_now, overview

UNITS = {
    "steps": "步",
    "heart_rate": "次/分",
    "sleep_duration": "分钟",
    "activity_duration": "分钟",
}
MEASUREMENT = re.compile(
    r"心率|心跳|步数|血压|睡眠|手环|穿戴|设备|活动时长|健康概览|基线|"
    r"(?:睡了?|走了|累计|测得|测量).{0,8}[\d零一二两三四五六七八九十百千万半]|"
    r"\d\s*(?:步|次/分|bpm|小时)|[零一二两三四五六七八九十百千万半]\s*(?:次/分|小时)",
    re.I,
)
_QUERY = re.compile(
    "趋势|查|看看|只看|多少|如何|怎样|怎么样|回顾|变化|对比|比较|多久|睡了几|走了几步|健康概览|[?？]"
)
_ATTRIBUTION = re.compile("情绪|心情|压力|疲惫|紧张|焦虑|很累|不累|有点累|精力|精神|抑郁|健康评分")
_UNAVAILABLE = {
    "conflict": "同一指标的记录存在冲突",
    "invalid_value": "读数或单位有误",
    "time_order": "记录时间不一致",
    "source": "缺少来源",
    "outdated": "记录已过期",
    "partial": "记录不完整",
    "insufficient_data": "有效样本不足",
}


def _timing(row: dict, now: datetime, day: str) -> str:
    details = []
    for field, label in (("measured_at", "测量"), ("synced_at", "同步")):
        if field in row:
            at = datetime.fromisoformat(row[field]).astimezone(now.tzinfo)
            stamp = at.strftime("%H:%M" if at.date().isoformat() == day else "%Y-%m-%d %H:%M")
            details.append(f"{stamp}{label}")
    if "measured_at" not in row and row["metric"] == "heart_rate":
        details.append("测量时间未知，无法确认当前心率")
    return "".join("，" + detail for detail in details)


def _comparison(rows: object, unit: str) -> str:
    comparisons = []
    for row in rows if isinstance(rows, list) else []:
        if row["status"] != "available" or "difference" not in row:
            continue
        diff = row["difference"]
        amount = str(abs(diff)).removesuffix(".0")
        change = ("多" if diff > 0 else "少") + amount + unit if diff else "持平"
        comparisons.append(f"与此前{row['days']}天的日均值相比{change}。")
    return "".join(comparisons) or "现有记录不足以按相同口径比较。"


def _describe(label: str, row: dict, day: str, now: datetime) -> str:
    if row.get("status") != "available":
        reason = _UNAVAILABLE.get(
            row.get("reason"), _UNAVAILABLE.get(row.get("status"), "缺少可用记录")
        )
        return f"{day} 的{label}{reason}，暂时无法确认数值。"
    source = row.get("source", "")
    if not re.fullmatch(r"[\w .-]{1,32}", source):
        source = "授权记录"
    unit = UNITS[row["metric"]]
    return f"{day} 的{label}记录为{row['value']}{unit}（来源为{source}{_timing(row, now, day)}）。"


def sleep_observation(row: dict, now: datetime, baseline: dict | None = None) -> str:
    note = _describe("睡眠时长", row, now.date().isoformat(), now)
    if baseline:
        note += _comparison([baseline], UNITS["sleep_duration"])
    return note


def asks_for_measurements(question: str) -> bool:
    return bool(
        (requested_metrics(question) or "健康概览" in question)
        and (_QUERY.search(question) or COMPARE.search(question))
    )


def measurements(question: str, context: dict, evidence: dict, corrections: dict) -> str:
    return "".join(
        _measurements(part, context, evidence, corrections) for part in health_questions(question)
    )


def _measurements(question: str, context: dict, evidence: dict, corrections: dict) -> str:
    now = local_now(context)
    day = health_day(question, now.date())
    labels = requested_metrics(question)
    data = evidence.get("健康概览")
    health = context.get("health")
    if health and health["day"] == day:
        data = overview(health, now)
    rows = (
        {row["metric"]: row for row in data["values"]}
        if isinstance(data, dict) and data["day"] == day
        else {}
    )
    if "健康概览" in question:
        labels.update({name: key for name, key in METRICS.items() if key in rows})
    results = []
    for label, metric in labels.items():
        if metric in corrections:
            continue
        trend = evidence.get(label)
        points = (
            trend["points"] if isinstance(trend, dict) and trend.get("metric") == metric else []
        )
        if not day:
            results.extend(
                _describe(label, r, r["day"], now) for r in sorted(points, key=lambda p: p["day"])
            )
            continue
        row = rows.get(metric) or next((p for p in points if p["day"] == day), {})
        results.append(_describe(label, row, day, now))
        if COMPARE.search(question) and row.get("status") == "available":
            baseline = trend.get("基线") if points else evidence.get(label + "基线")
            results.append(_comparison(baseline, UNITS[metric]))
    if not results and corrections:
        return ""
    if not day and not results and labels:
        return "你想查看哪一天或哪段时间的记录？"
    return "".join(results) or "没有足够的有效记录来确认这项健康数据。"


def health_reply(
    text: str,
    question: str,
    context: dict,
    evidence: dict,
    state: TurnState,
    *,
    conversation_only: bool,
    mixed_request: bool,
) -> tuple[str, str]:
    """Separate verified statements from any remaining text needing activity checks."""
    corrections = {key: value for key, value in state.reports.items() if key in UNITS}
    requested = bool(requested_metrics(question) or "健康概览" in question)
    asked = asks_for_measurements(question)
    risky = (
        MEASUREMENT.search(text)
        or (requested and re.search(r"\d", text))
        or _ATTRIBUTION.search(text)
    )
    if not risky and not asked and not corrections:
        return "", text
    reports = "、".join(state.reports.values())
    personal = f"你说自己{reports}，我会以你的自述为准。" if reports else ""
    if corrections and not asked and not conversation_only:
        return personal, ""
    if conversation_only or state.disputed or not requested:
        if MEASUREMENT.search(text) or (
            _ATTRIBUTION.search(text)
            and re.search(
                "说明|证明|可见|肯定|一定|所以|导致|健康评分|看起来|看来|你.{0,6}(?:非常|特别|很|应该)",
                text,
            )
        ):
            return personal or "目前无法确认这项判断。你自己现在感觉怎么样？", ""
        return "", text
    facts = measurements(question, context, evidence, corrections)
    return facts + personal, text if mixed_request and not risky else ""
