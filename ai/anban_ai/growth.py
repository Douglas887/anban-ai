"""Request-local reviews. Keep experiences, completed actions and totals distinct."""

import re
from collections import defaultdict
from datetime import date, datetime, timedelta

from .intent import INTEREST_REVIEW, positive_number
from .recommendation.discovery import REVIEW_CHOICE, custom_interests
from .recommendation.evidence import LABEL, profile
from .recommendation.experience import DESCRIPTIONS, opinions
from .security import TaskGrant
from .state import local_now

PERIOD = re.compile(
    r"今天|今日|昨天|昨日|这周|本周|上周|本月|这个月|上个月|上月|"
    r"(?:最?近|过去|这)(?:\d+|[一二三四五六七八九十两几]+)(?:天|周|个月)|"
    r"\d{4}-\d\d-\d\d|今年|去年|上学期|本学期|最近|这段时间|前天|明天|下周|\d+月"
)
DIMENSIONS = {"投入": "engaged", "成就感": "achievement", "放松": "relax", "喜欢": "preference"}


def action_window(text: str, today: date) -> tuple[date, date] | None:
    """None means an unbounded page, invalid periods require clarification."""
    dates = set(PERIOD.findall(text))
    if not dates:
        return None
    if len(dates) != 1:
        raise ValueError
    label = dates.pop()
    if label in {"今天", "今日"}:
        return today, today
    if label in {"昨天", "昨日"}:
        yesterday = today - timedelta(days=1)
        return yesterday, yesterday
    if label in {"本周", "这周", "上周"}:
        monday = today - timedelta(days=today.weekday())
        return (
            (monday - timedelta(days=7), monday - timedelta(days=1))
            if label == "上周"
            else (monday, today)
        )
    if label in {"本月", "这个月", "上月", "上个月"}:
        if label in {"上月", "上个月"}:
            today = today.replace(day=1) - timedelta(days=1)
        return today.replace(day=1), today
    if match := re.fullmatch(
        r"(?:最?近|过去|这)([1-9]\d?|[一二三四五六七八九十两]{1,3})(天|周)", label
    ):
        number = positive_number(match[1])
        if not number:
            raise ValueError
        days = number * (7 if match[2] == "周" else 1)
        return today - timedelta(days=days - 1), today
    day = date.fromisoformat(label)
    if day > today:
        raise ValueError
    return day, day


def timing_text(completed: int, seconds: int) -> str:
    # The tools expose whole seconds per action, not the underlying milliseconds.
    if completed and not seconds:
        return "这些行动未计时或每次计时不足1秒"
    return f"累计{seconds}秒"


def action_summary(
    page: dict, context: dict, grant: TaskGrant, window: tuple[date, date] | None
) -> str:
    """T13 records start time, not completion time. Count a single latest revision."""
    now = local_now(context)
    latest = {}
    conflicts = set()
    for row in page["items"]:
        key = row["id"]
        previous = latest.get(key)
        if not previous or row["version"] > previous["version"]:
            latest[key] = row
            conflicts.discard(key)
        elif row["version"] == previous["version"] and row != previous:
            conflicts.add(key)
    count = seconds = 0
    omitted = bool(conflicts or page["has_more"])
    for key, row in latest.items():
        if key in conflicts or row["status"] != "completed":
            continue
        if "started_at" in row:
            start = datetime.fromisoformat(row["started_at"]).astimezone(now.tzinfo)
            if start > now:
                omitted = True
                continue
            day = start.date()
            if window and not window[0] <= day <= window[1]:
                continue
            if (grant.start_date and day < grant.start_date) or (
                grant.end_date and day > grant.end_date
            ):
                omitted = True
                continue
        elif window or grant.start_date or grant.end_date:
            omitted = True
            continue
        count += 1
        seconds += row["elapsed_seconds"]
    scope = f"{window[0]} 至 {window[1]} 开始的" if window else ""
    result = f"在可核对的{scope}行动中，已完成{count}次，{timing_text(count, seconds)}。"
    if omitted:
        result += "这里只统计了部分可核对的记录。"
    if grant.start_date or grant.end_date:
        result += "统计仅限授权日期范围。"
    return result


def interest_summary(
    question: str, context: dict, feedback: list[dict], history: list[dict], *, ask: bool
) -> str:
    """Use canonical labels only. A missing timestamp cannot establish recency."""
    result = []
    interests = bool(INTEREST_REVIEW.search(question))
    if interests:
        scene = context.get("scene", {}).get("scene", "unknown")
        prefs = profile(context, {}, scene)
        for source, lead in (
            ("memory", "已确认的兴趣记忆包括"),
            ("preferences", "当前兴趣设置包括"),
        ):
            labels = sorted(LABEL[k] for k, v in prefs.topics.items() if v == source)
            if source == "preferences":
                labels.extend(custom_interests(context.get("preferences", [])))
            if labels:
                result.append(lead + "、".join(labels[:5]) + "。")
        if not result:
            result.append("暂时无法确认你的兴趣偏好。")
    wanted = {code for word, code in DIMENSIONS.items() if word in question}
    by_topic = defaultdict(list)
    for vote in opinions(feedback, history[-12:], set(), ""):
        by_topic[vote.target.removeprefix("topic:")].append(vote)
    findings = []
    for topic, votes in sorted(by_topic.items()):
        selected = [v for v in votes if v.score == 1 and (not wanted or wanted & v.dimensions)]
        if not selected:
            continue
        if any(v.score != 1 for v in votes):
            findings.append(f"关于{LABEL[topic]}的体验评价不一致，暂不判断喜好。")
            continue
        dimensions = set().union(*(v.dimensions for v in selected))
        descriptions = "、".join(
            label
            for code, label in DESCRIPTIONS.items()
            if code in (wanted or dimensions) and code in dimensions
        )
        source = (
            "本次对话中你提到"
            if selected[0].source == "history"
            else f"有{len(selected)}条获准使用的反馈提到"
        )
        findings.append(f"{source}{LABEL[topic]}时{descriptions}。")
    result.extend(findings[:3])
    if feedback and findings:
        result.append("反馈没有时间标记，无法据此判断先后或最近的排名。")
    if interests and re.search("变化|改变|发展|趋势", question):
        result.append("目前无法确认兴趣随时间的变化。")
    elif not interests and not findings:
        result.append("现有记录不足以确定哪次体验最符合你的描述。")
    if "坚持" in question:
        result.append("现有数据无法确认持续参与的频率。")
    if not ask:
        return "".join(result)
    if not findings and "投入" in question:
        result.append("最近哪件事让你很投入？")
    else:
        result.append(REVIEW_CHOICE)
    return "".join(result)
