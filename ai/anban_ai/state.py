"""Turn-local self reports and descriptive evidence for API11 chat."""

import re
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from .schedules import timezone_for

UNITS = {"sleep_duration": "min", "activity_duration": "min", "steps": "steps", "heart_rate": "bpm"}
CUMULATIVE = {"steps", "activity_duration"}
# Product defaults for using an observation *now*, independent of sync cadence.
CURRENT_MINUTES = {"heart_rate": 15, "steps": 60, "activity_duration": 60}
UPDATE_MINUTES = 15
ENERGY_HIGH = {
    "不累",
    "不困",
    "很有精神",
    "精力充沛",
    "精神不错",
    "精神挺好",
    "精神很好",
    "精力很好",
    "精力挺好",
}
ENERGY_MODERATE = {"不太累", "不怎么累", "精力一般", "精神一般"}
UNUSABLE = {"missing", "partial", "outdated", "incomparable", "insufficient_data"}
REPORTS = {
    "精力": re.compile(
        "|".join(sorted(ENERGY_HIGH | ENERGY_MODERATE))
        + r"|有点累|很累|好累|太累了|疲惫|没精神|没力气|很困|好困|精力不足|精力很低|精神很差"
    ),
    "感受": re.compile(
        r"心情很好|心情不错|心情不好|不焦虑|不难过|很开心|很烦|心烦|焦虑|难过|委屈|压力很?大"
    ),
    "睡眠": re.compile(r"没睡好|睡不好|睡得不好|睡得很好|睡得不错|睡得挺好|睡够了|没睡够"),
}
OTHER = re.compile(
    r"如果|假如|要是|别人|室友|同学|朋友|他说|她说|你|(?:手环|设备|手表|数据|记录).{0,4}(?:说|显示|认为)"
)
REJECT = re.compile(
    r"(?:手环|手表|设备|数据|记录|步数|心率|睡眠|活动时长).{0,10}"
    r"(?:不太?准|不对|不可信|有问题|有误|错误|记错|测错|算错|没有?[戴带]|坏了|不是我的)"
    r"|(?:没有?[戴带]|忘了戴|摘了).{0,4}(?:手环|手表|设备)"
    r"|(?:忽略|别|不用|不要|不想|不参考).{0,8}"
    r"(?:手环|手表|设备|数据|读数|记录|步数|心率|睡眠|活动时长)"
)
_NUMBER = r"\s*[\d零一二两三四五六七八九十百千万半]{1,10}(?:\.\d{1,4})?\s*"
_REPLACEMENT = re.compile(
    r"(?:其实我|我实际(?:上)?|我明明|实际上我|实际我)(?:只|才|一共)?(?:"
    rf"(?P<sleep_duration>睡了?{_NUMBER}(?:个?小时|分钟))|"
    rf"(?P<steps>走了?{_NUMBER}步)|"
    rf"(?P<activity_duration>(?:运动|活动)了?{_NUMBER}(?:个?小时|分钟))|"
    rf"(?P<heart_rate>心率(?:是|为)?{_NUMBER}(?:次/分|bpm)))"
)


def replacements(text: str) -> dict[str, str]:
    """Only explicit first-person corrections to a device record qualify."""
    if not re.search("手环|手表|设备|穿戴|记录|计步器", text):
        return {}
    if re.search("如果|假如|室友|朋友|同学|他说|她说|上周|以前|前天", text):
        return {}
    found = {}
    for clause in re.split("[，,。!！；;]", text):
        match = _REPLACEMENT.search(clause)
        if not match or re.search("吗|么|[?？]", clause):
            continue
        found.update({metric: value for metric, value in match.groupdict().items() if value})
    return found


HEALTH_GUIDANCE = (
    "本人自述优先，当前说法覆盖旧判断。若引用设备，说明实际日期、来源、数值和单位，"
    "睡眠日期按醒来日标注。区分测量与同步时间，不推算同步频率。"
    "只用 available 的数值，缺失不算零。当天步数和活动时长不能与历史全天值比较。"
    "仅可引用已计算的差值（对比日减历史均值），基线不含对比日。"
    "incomparable 即使有历史均值也只能单独描述。禁止推断涨跌趋势、健康评分、病因或情绪。"
    "依据不足时说明局限，仍可按本人描述回答。感受未说明且影响建议时只问一个简短问题，"
    "已明确表达时不要反复确认。"
)


@dataclass(frozen=True)
class TurnState:
    reports: dict[str, str]
    disputed: bool

    @classmethod
    def parse(cls, text: str) -> "TurnState":
        reports = {}
        for clause in re.split(r"[，,。！!；;？?\n]|但是|不过|其实|但", text):
            if OTHER.search(clause) or re.search(
                r"昨天|以前|之前|上周|前天|是不是|是否|会不会|吗$|么$", clause
            ):
                continue
            for name, pattern in REPORTS.items():
                for match in pattern.finditer(clause):
                    prefix = clause[max(0, match.start() - 3) : match.start()]
                    if not re.search(r"(?:不|没|不是|没有|别|避免|不想|不会|让人)$", prefix):
                        reports[name] = match.group()
        corrections = replacements(text)
        reports.update(corrections)
        return cls(reports, bool(REJECT.search(text) or corrections))

    @property
    def energy(self) -> str | None:
        cue = self.reports.get("精力")
        if not cue:
            return None
        if cue in ENERGY_HIGH:
            return "high"
        return "medium" if cue in ENERGY_MODERATE else "low"

    def guidance(self) -> str:
        if self.disputed:
            return (
                "本轮停用穿戴数据，包括历史、摘要中引用的设备结果。采纳用户纠正，"
                "只依据本人描述回应，不声称已修改或永久删除记录。"
            )
        return HEALTH_GUIDANCE


def local_now(context: dict) -> datetime:
    now = datetime.fromisoformat(context["now"])
    return now.astimezone(timezone_for(context["timezone"])) if "timezone" in context else now


def _valid_number(number: object, metric: str, *, mean: bool = False) -> bool:
    """Reject malformed daily aggregates. These are format guards, not health scores."""
    if type(number) not in (int, float) or not 0 <= number < 1_000_000:
        return False
    if metric == "steps":
        return mean or int(number) == number
    if metric == "heart_rate":
        return 0 < number < 1000
    return number <= 24 * 60


def reading(row: dict, day: date, now: datetime) -> dict:
    """Keep provenance and availability, withholding unreliable numbers from generation."""
    metric = row["metric"]
    result = {k: row[k] for k in ("metric", "source", "measured_at", "synced_at") if k in row}
    result["unit"] = UNITS[metric]
    status = row["status"]
    if status != "available":
        return {**result, "status": status if status in UNUSABLE else "incomparable"}
    if "source" in row and not row["source"].strip():
        return {**result, "status": "incomparable", "reason": "source"}
    if row["unit"] != UNITS[metric] or not _valid_number(row.get("value"), metric):
        return {**result, "status": "incomparable", "reason": "invalid_value"}
    if day > now.date():
        return {**result, "status": "incomparable"}
    measured = synced = None
    for key in ("measured_at", "synced_at"):
        if key in row:
            timestamp = datetime.fromisoformat(row[key])
            if timestamp > now or (measured is not None and timestamp < measured):
                return {**result, "status": "incomparable", "reason": "time_order"}
            local_day = timestamp.astimezone(now.tzinfo).date()
            if key == "measured_at":
                measured = timestamp
                if local_day != day:
                    return {**result, "status": "outdated"}
            else:
                synced = timestamp
                if local_day < day:
                    return {**result, "status": "incomparable", "reason": "time_order"}
    reference = measured or synced
    if day == now.date() and reference and metric in CURRENT_MINUTES:
        if now.timestamp() - reference.timestamp() > 60 * CURRENT_MINUTES[metric]:
            return {**result, "status": "outdated", "reason": "age"}
    if day == now.date() and metric in CUMULATIVE:
        result["comparison_status"] = "incomparable"
    return {**result, "status": "available", "value": row["value"]}


def overview(health: dict, now: datetime) -> dict:
    day = date.fromisoformat(health["day"])
    groups: dict[str, list[dict]] = {}
    for row in health["values"]:
        groups.setdefault(row["metric"], []).append(row)
    values = []
    for metric, rows in groups.items():
        first = rows[0]
        # A sync timestamp alone cannot identify a replay of the same measurement.
        if len(rows) > 1 and (not first.get("measured_at") or any(r != first for r in rows[1:])):
            values.append(
                {
                    "metric": metric,
                    "unit": UNITS[metric],
                    "status": "incomparable",
                    "reason": "conflict",
                }
            )
        else:
            values.append(reading(first, day, now))
    return {"day": health["day"], "values": values}


def fresh_update(health: dict | None, now: datetime) -> bool:
    if not health or health["day"] != now.date().isoformat():
        return False
    for item in overview(health, now)["values"]:
        if item["status"] != "available":
            continue
        timestamp = item.get("synced_at") or item.get("measured_at")
        if (
            timestamp
            and now.timestamp() - datetime.fromisoformat(timestamp).timestamp()
            <= UPDATE_MINUTES * 60
        ):
            return True
    return False


def can_compare(row: dict, day: date, now: datetime) -> bool:
    return row.get("status") == "available" and not (
        day == now.date() and row["metric"] in CUMULATIVE
    )


def comparisons(
    row: dict, baselines: list[dict], day: date, now: datetime, start: date | None = None
) -> list[dict]:
    """Compare only complete, granted windows. No AI-defined health thresholds."""
    if not can_compare(row, day, now):
        return []
    counts = Counter(item["days"] for item in baselines)
    results = []
    for item in baselines:
        days = item["days"]
        if start and (day - start).days < days:
            continue
        label = item["label"]
        entry = {"days": days, "valid_days": item["valid_days"]}
        results.append(entry)
        if (
            counts[days] != 1
            or item["metric"] != row["metric"]
            or item["unit"] != row["unit"]
            or item["valid_days"] > days
        ):
            entry["status"] = "incomparable"
        elif label in {"missing", "outdated", "insufficient_data"}:
            entry["status"] = label
        elif item["valid_days"] < days:
            entry["status"] = "insufficient_data"
        elif not _valid_number(item.get("mean"), row["metric"], mean=True):
            entry["status"] = "incomparable"
        else:
            entry.update(mean=item["mean"], unit=row["unit"])
            if label == "incomparable":
                entry["status"] = "incomparable"
            else:
                entry["status"] = "available"
                entry["difference"] = float(Decimal(str(row["value"])) - Decimal(str(item["mean"])))
    return results
