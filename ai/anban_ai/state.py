"""Turn-local self reports and descriptive evidence for API11 chat."""

import re
import sys
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

UNITS = {"sleep_duration": "min", "activity_duration": "min", "steps": "steps", "heart_rate": "bpm"}
CUMULATIVE = {"steps", "activity_duration"}
UNUSABLE = {"missing", "partial", "outdated", "incomparable", "insufficient_data"}
REPORTS = {
    "精力": re.compile(
        r"不太累|不累|不困|很有精神|精力充沛|精神不错|有点累|很累|好累|太累了|疲惫|"
        r"没精神|没力气|很困|好困|精力不足"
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
        for clause in re.split(r"[，,。！!；;\n]|但是|不过|其实|但", text):
            if OTHER.search(clause) or re.search(r"昨天|以前|之前|上周|前天|[?？]$", clause):
                continue
            for name, pattern in REPORTS.items():
                for match in pattern.finditer(clause):
                    prefix = clause[max(0, match.start() - 3) : match.start()]
                    if not re.search(r"(?:不|没|不是|没有|别|避免|不想|不会|让人)$", prefix):
                        reports[name] = match.group()
        return cls(reports, bool(REJECT.search(text)))

    def guidance(self) -> str:
        if self.disputed:
            return (
                "本轮停用穿戴数据，包括历史、摘要中引用的设备结果。采纳用户纠正，"
                "只依据本人描述回应，不声称已修改或永久删除记录。"
            )
        return HEALTH_GUIDANCE


def _valid_number(number: object, metric: str) -> bool:
    if type(number) not in (int, float) or not 0 <= number <= sys.float_info.max:
        return False
    return metric != "heart_rate" or number > 0


def reading(row: dict, day: date, now: datetime) -> dict:
    """Keep provenance and availability, withholding unreliable numbers from generation."""
    metric = row["metric"]
    result = {k: row[k] for k in ("metric", "source", "measured_at", "synced_at") if k in row}
    result["unit"] = UNITS[metric]
    status = row["status"]
    if status != "available":
        return {**result, "status": status if status in UNUSABLE else "incomparable"}
    if row["unit"] != UNITS[metric] or not _valid_number(row.get("value"), metric):
        return {**result, "status": "incomparable"}
    if day > now.date():
        return {**result, "status": "incomparable"}
    measured = None
    for key in ("measured_at", "synced_at"):
        if key in row:
            timestamp = datetime.fromisoformat(row[key])
            if timestamp > now or (measured is not None and timestamp < measured):
                return {**result, "status": "incomparable"}
            if key == "measured_at":
                measured = timestamp
                if timestamp.astimezone(now.tzinfo).date() != day:
                    return {**result, "status": "outdated"}
    if day == now.date() and metric in CUMULATIVE:
        result["comparison_status"] = "incomparable"
    return {**result, "status": "available", "value": row["value"]}


def overview(health: dict, now: datetime) -> dict:
    day = date.fromisoformat(health["day"])
    counts = Counter(item["metric"] for item in health["values"])
    values = []
    for row in health["values"]:
        if counts[row["metric"]] > 1:
            row = {**row, "status": "incomparable"}
        values.append(reading(row, day, now))
    return {"day": health["day"], "values": values}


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
        elif not _valid_number(item.get("mean"), row["metric"]):
            entry["status"] = "incomparable"
        else:
            entry.update(mean=item["mean"], unit=row["unit"])
            if label == "incomparable":
                entry["status"] = "incomparable"
            else:
                entry["status"] = "available"
                entry["difference"] = float(Decimal(str(row["value"])) - Decimal(str(item["mean"])))
    return results
