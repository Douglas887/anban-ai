"""Plan only explicit reads. The model cannot supply tool names, dates or credentials."""

import asyncio
import json
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from time import time
from uuid import uuid4

from .errors import ServiceError, denied
from .growth import PERIOD, action_summary, action_window
from .intent import (
    ACTION_REVIEW,
    FREE_TIME,
    GOALS,
    INTEREST_REVIEW,
    PROGRESS,
    RECALL,
    REPORTED_DURATION,
    Decision,
    Intent,
    lookup_blocked,
    minutes_in,
    task_parts,
)
from .recommendation.experience import visible_feedback
from .security import TaskGrant
from .state import TurnState, can_compare, comparisons, local_now, overview, reading
from .tools import ToolsClient, unavailable

METRICS = {
    "步数": "steps",
    "心率": "heart_rate",
    "睡眠时长": "sleep_duration",
    "活动时长": "activity_duration",
}
RELATIVE = {"昨天": -1, "今天": 0, "今晚": 0, "明天": 1, "明晚": 1, "后天": 2}
MAX_CALLS = 3
BUDGET_EXHAUSTED = "本轮查询次数已用完"
COMPARE = re.compile(r"基线|平时|往常|以往|历史均值|平均水平|历史平均|个人平均")


@dataclass(frozen=True)
class Query:
    name: str
    label: str
    arguments: dict | None  # None means the requested period needs clarification.
    compare: bool = False
    ranking_only: bool = False
    requested_label: str = ""
    window: tuple[date, date] | None = None


def _day(text: str, today: date) -> str | None:
    dates = list(
        dict.fromkeys(re.findall(r"\d{4}-\d{2}-\d{2}|昨天|今天|今晚|明天|明晚|后天", text))
    )
    if len(dates) != 1:
        return None
    value = dates[0]
    try:
        if value in RELATIVE:
            return (today + timedelta(days=RELATIVE[value])).isoformat()
        return date.fromisoformat(value).isoformat()
    except (OverflowError, ValueError):
        return None


def _trend(text: str, today: date, day: str | None) -> dict | None:
    if day:
        return {"start_date": day, "end_date": day}
    if re.search(r"近(?:7天|七天|一周)", text):
        try:
            return {
                "start_date": (today - timedelta(days=6)).isoformat(),
                "end_date": today.isoformat(),
            }
        except OverflowError:
            return None
    return None


def health_day(text: str, today: date) -> str | None:
    # Sleep belongs to the wake-up day.
    if "昨晚" in text and "睡" in text and not re.search(r"昨天|明天|后天|\d{4}-", text):
        return today.isoformat()
    if re.search(r"现在|当前|此刻|刚刚|今日", text) and not re.search(
        r"昨天|明天|后天|前天|趋势|最近|上周|\d{4}-", text
    ):
        return today.isoformat()
    return _day(text, today)


def requested_metrics(text: str) -> dict[str, str]:
    return {
        label: metric
        for label, metric in METRICS.items()
        if label in text
        or (metric == "sleep_duration" and re.search("睡眠|睡了多久|睡了几", text))
        or (metric == "steps" and re.search("走了多少步|走了几步", text))
    }


def health_questions(text: str) -> list[str]:
    """Planning and rendering must agree on the date of each measurement."""
    parts = task_parts(text)
    relevant = [p for p in parts if requested_metrics(p) or "健康概览" in p]
    if not relevant:
        return [text]
    if len(relevant) == 1:
        if any(
            FREE_TIME.search(p) or re.search("成长统计|成长概览", p)
            for p in parts
            if p not in relevant
        ):
            return relevant
        return [text]
    # Repeated questions for a single metric with conflicting dates need
    # clarification. Do not overwrite one day's evidence with another's.
    seen = set()
    for part in relevant:
        keys = set(requested_metrics(part)) or {"健康概览"}
        if keys & seen:
            return [text]
        seen.update(keys)
    return relevant


def _health_queries(text: str, context: dict, now: datetime) -> list[Query]:
    day = health_day(text, now.date())
    health = context.get("health", {})
    matching_day = day and health.get("day") == day
    queries = []
    if "健康概览" in text and not matching_day:
        return [Query("get_health_overview", "健康概览", {"date": day} if day else None)]
    compare = bool(COMPARE.search(text))
    if not re.search(
        r"趋势|查|看看|只看|多少|如何|怎么样|回顾|变化|基线|对比|比较|睡了多久|睡了几|走了几步|[?？]",
        text,
    ) and not (compare and re.search(r"[？?]|吗|怎样|比一比|差几|相比|比如何", text)):
        return queries
    period = _trend(text, now.date(), day)
    for label, metric in requested_metrics(text).items():
        matched = matching_day and any(v["metric"] == metric for v in health["values"])
        if matched:
            if compare:
                current = next(v for v in overview(health, now)["values"] if v["metric"] == metric)
                if can_compare(current, date.fromisoformat(day), now):
                    queries.append(
                        Query(
                            "get_health_baselines", label + "基线", {"metric": metric, "date": day}
                        )
                    )
            continue
        args = None
        if period:
            args = {**period, "metric": metric, "include_details": False, "granularity": "day"}
        queries.append(Query("get_health_trends", label, args, compare=compare and bool(day)))
    return queries


def plan(
    decision: Decision, text: str, context: dict, state: TurnState | None = None
) -> list[Query]:
    if decision.support.conversation_only or lookup_blocked(text):
        return []
    now = local_now(context)
    parts = task_parts(text)
    intents = decision.intents
    queries = []
    if Intent.SCHEDULE in intents:
        if decision.free_time:
            slots = [p for p in parts if FREE_TIME.search(p)]
            scope = "".join(slots) or text
            day = _day(scope, now.date())
            args = {"date": day} if day else None
            minimum = minutes_in(REPORTED_DURATION.sub("", scope))
            if args and minimum:
                args["min_duration_minutes"] = minimum
            queries.append(Query("get_free_time", "空档", args))
        if "scene" not in context and re.search(r"免打扰(?:吗|了吗|开了吗)|是否.{0,6}免打扰", text):
            queries.append(Query("get_current_scene", "当前场景", {}))
    records = []
    if Intent.REVIEW in intents:
        records = [
            p for p in parts if ACTION_REVIEW.search(p) or (PROGRESS.search(p) and PERIOD.search(p))
        ]
        if any(PROGRESS.search(p) and p not in records for p in parts):
            queries.append(Query("get_growth_overview", "成长统计", {}))
        if records:
            try:
                window = action_window("".join(records), now.date())
                queries.append(
                    Query("get_activity_history", "行动记录", {"limit": 20}, window=window)
                )
            except (ValueError, OverflowError):
                queries.append(Query("get_activity_history", "行动记录", None))
        if RECALL.search(text) or INTEREST_REVIEW.search(text):
            queries.append(Query("get_feedback_history", "体验回顾", {"limit": 20}))
    state = state or TurnState.parse(text)
    if not state.disputed and (Intent.REVIEW in intents or "健康概览" in text):
        for question in health_questions(text):
            queries.extend(_health_queries(question, context, now))

    # Independent questions precede extra personalization. Preserve their
    # order in the user's request when the budget cannot cover all of them.
    def position(query: Query) -> int:
        for index, part in enumerate(parts):
            if (
                (query.label == "空档" and FREE_TIME.search(part))
                or (query.label == "当前场景" and "免打扰" in part)
                or (query.label == "成长统计" and PROGRESS.search(part) and not PERIOD.search(part))
                or (query.label == "行动记录" and part in records)
                or (query.label == "兴趣偏好" and GOALS.search(part))
                or (
                    query.label == "体验回顾"
                    and (RECALL.search(part) or INTEREST_REVIEW.search(part))
                )
                or query.label.removesuffix("基线") in requested_metrics(part)
                or query.label in part
            ):
                return index
        return len(parts)

    if GOALS.search(text) or (
        "preferences" not in context
        and (
            INTEREST_REVIEW.search(text)
            or re.search(
                r"(?:按|根据|参考|结合|查|看看).{0,6}(?:偏好|兴趣|喜好)|我的偏好是什么", text
            )
        )
    ):
        queries.append(Query("get_user_preferences", "兴趣偏好", {}))
    queries.sort(key=position)
    return queries


def _project(query: Query, result, context: dict, grant: TaskGrant):
    now = local_now(context)
    args = query.arguments
    if query.name == "get_activity_templates":
        if result["page"] != args["page"] or len(result["items"]) > args["page_size"]:
            raise unavailable()
        return result["items"]
    if query.name == "get_activity_history":
        if len(result["items"]) > args["limit"]:
            raise unavailable()
        return action_summary(result, context, grant, query.window)
    if query.name == "get_feedback_history":
        if len(result["items"]) > args["limit"]:
            raise unavailable()
        return visible_feedback(result["items"], completed_only=not query.ranking_only)
    if query.name == "get_user_preferences":
        return {key: [tag["name"] for tag in result[key]] for key in ("interests", "goals")}
    if query.name == "get_health_overview":
        if result["day"] != args["date"]:
            raise unavailable()
        return overview(result, now)
    if query.name == "get_health_baselines":
        health = overview(context["health"], now)
        row = next(v for v in health["values"] if v["metric"] == args["metric"])
        return comparisons(row, result, date.fromisoformat(args["date"]), now, grant.start_date)
    if query.name == "get_free_time":
        for slot in result:
            start, end = (datetime.fromisoformat(slot[key]) for key in ("start", "end"))
            if (
                start.astimezone(now.tzinfo).date().isoformat() != args["date"]
                or end <= start
                or (end - start).total_seconds() < args.get("min_duration_minutes", 0) * 60
            ):
                raise unavailable()
    if query.name == "get_health_trends":
        trend = result["trend"]
        if trend["granularity"] != "day":
            raise unavailable()
        points = []
        seen = set()
        for point in trend["points"]:
            day = datetime.fromisoformat(point["at"]).astimezone(now.tzinfo).date()
            if not args["start_date"] <= day.isoformat() <= args["end_date"]:
                raise denied()
            if day in seen:
                raise unavailable()
            seen.add(day)
            row = reading({**point, "unit": trend["unit"], "metric": trend["metric"]}, day, now)
            points.append({"day": day.isoformat(), **row})
        data = {"metric": trend["metric"], "points": points}
        if query.compare and len(points) == 1:
            data["基线"] = comparisons(
                points[0],
                trend["baselines"],
                date.fromisoformat(args["end_date"]),
                now,
                grant.start_date,
            )
        return data
    return result


def _compact(queries: list[Query], grant: TaskGrant) -> list[Query]:
    """Try one same-day summary, retaining narrower requests as fallbacks.

    T03 cannot select a subset of metrics. Never widen an explicit read or
    replace trend, baseline, or optional ranking data with a bulk query.
    """
    if len(grant.metrics) < 2 or any(q.name == "get_health_overview" for q in queries):
        return queries
    daily = {}
    for index, q in enumerate(queries):
        args = q.arguments
        if (
            q.name == "get_health_trends"
            and not q.ranking_only
            and not q.compare
            and args
            and args["start_date"] == args["end_date"]
        ):
            daily.setdefault(args["start_date"], {})[args["metric"]] = index
    for day, metrics in daily.items():
        if metrics.keys() == grant.metrics:
            i = min(metrics.values())
            summary = Query("get_health_overview", "健康概览", {"date": day})
            return [*queries[:i], summary, *queries[i:]]
    return queries


def _covered(query: Query, evidence: dict) -> bool:
    summary = evidence.get("健康概览")
    args = query.arguments
    return bool(
        query.name == "get_health_trends"
        and not query.compare
        and args
        and isinstance(summary, dict)
        and args["start_date"] == args["end_date"] == summary["day"]
        and any(r["metric"] == args["metric"] for r in summary["values"])
    )


async def dispatch(
    queries: list[Query],
    context: dict,
    grant: TaskGrant,
    tools: ToolsClient | None,
    evidence: dict,
    ranking: dict | None = None,
    *,
    allow_summary: bool = True,
) -> AsyncIterator[tuple[str, dict]]:
    """Emit only API11 progress. Store bounded, validated evidence for this turn."""
    pending = []
    if allow_summary and "get_health_overview" in context["tools"]:
        queries = _compact(queries, grant)
    for query in queries:
        if query.arguments is None:
            evidence[query.label] = "时间范围不明确，请追问日期或范围"
            continue
        if not query.ranking_only:
            evidence[query.label] = "未获取，请说明无法查询，不推测结果"
        if tools is None or query.name not in context["tools"]:
            continue
        try:
            if query.name == "get_health_overview" and not grant.metrics:
                raise denied()
            grant.check_range(query.arguments)
            if query.name == "get_health_baselines" and grant.start_date:
                day = date.fromisoformat(query.arguments["date"])
                if (day - grant.start_date).days < 30:
                    raise denied()
        except ServiceError:
            if not query.ranking_only:
                evidence[query.label] = "未获取，超出授权范围"
            continue
        if query not in pending:
            pending.append(query)
    if not pending or tools is None:
        return

    try:
        async with asyncio.timeout(grant.exp - time()):
            available = {item["name"] for item in await tools.discover()}
    except ServiceError as exc:
        if exc.code == 20002:
            raise
        return

    permitted = [q for q in pending if q.name in available]
    calls = 0
    for query in permitted:
        if _covered(query, evidence):
            evidence.pop(query.label, None)
            continue
        projection_context = context
        if query.ranking_only and query.name != "get_current_scene":
            if ranking is None or ranking.get("scene_pending") or ranking["requirements"].blocked:
                continue
            if query.name != "get_activity_templates" and not ranking.get("templates"):
                continue
            if query.name == "get_health_baselines":
                # A same-turn T03 may supply the reference reading for T05.
                health = evidence.get("健康概览", context.get("health"))
                if not isinstance(health, dict) or health["day"] != query.arguments["date"]:
                    continue
                if not any(
                    row["metric"] == query.arguments["metric"] and row["status"] == "available"
                    for row in overview(health, local_now(context))["values"]
                ):
                    continue
                projection_context = context | {"health": health}
        if calls >= MAX_CALLS:
            if query.requested_label:
                evidence[query.requested_label] = BUDGET_EXHAUSTED
            elif not query.ranking_only:
                evidence[query.label] = BUDGET_EXHAUSTED
            continue
        grant.check(context["task_id"], [query.name])
        calls += 1
        progress = {"tool_name": query.name, "call_id": uuid4().hex}
        yield "tool_start", progress
        try:
            async with asyncio.timeout(grant.exp - time()):
                result = await tools.invoke(query.name, progress["call_id"], query.arguments)
            data = _project(query, result, projection_context, grant)
            size_limit = (
                65536 if query.ranking_only or query.name == "get_feedback_history" else 4096
            )
            if len(json.dumps(data, ensure_ascii=False, allow_nan=False).encode()) > size_limit:
                raise unavailable()
            if query.name == "get_current_scene" and ranking and ranking.get("scene_pending"):
                needs = ranking["requirements"].with_scene(data, context["now"])
                ranking.update(requirements=needs, scene=data, scene_pending=False)
                if ranking.get("templates") and not needs.has_candidate(ranking["templates"]):
                    ranking["templates"] = []
            if query.name == "get_feedback_history" and not query.ranking_only:
                # Reviews and ranking share one T14 read. Keep raw text out of chat evidence.
                if ranking is not None:
                    ranking["feedback"] = data
                evidence[query.label] = True
            elif query.ranking_only:
                if query.name == "get_activity_templates" and not ranking[
                    "requirements"
                ].has_candidate(data):
                    # Don't fetch personal preferences or feedback for an infeasible pool.
                    data = []
                ranking[query.label] = data
            else:
                evidence[query.label] = data
                if ranking is not None and query.name == "get_user_preferences":
                    ranking["preferences"] = data
        except (ValueError, OverflowError, ServiceError, TimeoutError) as exc:
            yield "tool_end", {**progress, "ok": False}
            if isinstance(exc, TimeoutError) or (
                isinstance(exc, ServiceError) and exc.code == 20002
            ):
                raise
        else:
            yield "tool_end", {**progress, "ok": True}
