"""Use only today's authorized, validated measurements to adjust activity ranking."""

import re
from dataclasses import replace

from ..dispatch import Query, health_day
from ..health_reply import asks_for_measurements, sleep_observation
from ..state import TurnState, local_now, overview
from ..usage import Usage
from .constraints import Requirements, step_target, steps_below_goal

BASELINES = "get_health_baselines"
TRENDS = "get_health_trends"
SLEEP = "sleep_duration"


def _today(context: dict) -> dict[str, dict]:
    now = local_now(context)
    health = context.get("health")
    if not health or health["day"] != now.date().isoformat():
        return {}
    return {row["metric"]: row for row in overview(health, now)["values"]}


def _sleep_relevant(text: str, needs: Requirements) -> bool:
    # A reported energy level or an explicit intensity takes priority.
    return not (
        needs.energy or needs.required.intensities or "睡眠" in TurnState.parse(text).reports
    )


def supplement(
    regular: list[Query], context: dict, text: str, needs: Requirements, usage: Usage
) -> list[Query]:
    """Keep explicit reads and add only missing evidence for this decision."""
    queries = list(regular)
    now = local_now(context)
    day = now.date().isoformat()
    if health_day(text, now.date()) not in {None, day} or re.search(
        "昨天|前天|明天|上周|趋势", text
    ):
        return queries
    rows = _today(context)
    allowed = context["tools"]
    sleep = _sleep_relevant(text, needs)
    single_metric = sum(query.name == TRENDS for query in regular) == 1
    planned = set()
    overview_planned = False
    for index, query in enumerate(queries):
        if query.name == "get_health_overview":
            overview_planned = query.arguments == {"date": day}
            continue
        if query.name not in {BASELINES, TRENDS}:
            continue
        args = query.arguments or {}
        metric = args.get("metric")
        planned.add(metric)
        if (
            sleep
            and single_metric
            and query.name == TRENDS
            and metric == SLEEP
            and args["start_date"] == args["end_date"] == day
            and usage.permits_query(query.name, args, compare=True)
        ):
            queries[index] = replace(query, compare=True)
    if (
        not overview_planned
        and "steps" not in rows
        and "steps" not in planned
        and step_target(text)
    ):
        if TRENDS in allowed and not usage.blocks("steps", day, day):
            queries.append(_daily("steps", "步数", day))
    if not sleep or SLEEP in planned or usage.profile:
        return queries
    args = {"metric": SLEEP, "date": day}
    if not usage.permits_query(BASELINES, args):
        return queries
    if overview_planned or SLEEP in rows:
        if BASELINES in allowed and (overview_planned or rows[SLEEP]["status"] == "available"):
            queries.append(Query(BASELINES, "睡眠时长基线", args, ranking_only=True))
    elif TRENDS in allowed and re.search("睡眠|昨晚睡|根据穿戴|结合手环", text):
        queries.append(_daily(SLEEP, "睡眠时长", day))
    return queries


def _daily(metric: str, label: str, day: str) -> Query:
    return Query(
        TRENDS,
        label,
        {
            "metric": metric,
            "start_date": day,
            "end_date": day,
            "granularity": "day",
            "include_details": False,
        },
        compare=metric == SLEEP,
        ranking_only=True,
    )


def apply_wearable(
    context: dict, text: str, needs: Requirements, evidence: dict
) -> tuple[Requirements, str]:
    """Prefer the seven-day comparison. Use thirty days only when the week is incomplete."""
    now = local_now(context)
    day = now.date().isoformat()
    rows = _today(context)
    summary = evidence.get("健康概览")
    if isinstance(summary, dict) and summary["day"] == day:
        rows.update({r["metric"]: r for r in summary["values"]})
    baselines = evidence.get("睡眠时长基线")
    for label in ("步数", "睡眠时长"):
        trend = evidence.get(label)
        if not isinstance(trend, dict):
            continue
        for point in trend["points"]:
            if point["day"] == day and point["metric"] not in rows:
                rows[point["metric"]] = point
                if point["metric"] == SLEEP:
                    baselines = trend.get("基线")
    if steps_below_goal(text, list(rows.values())):
        needs = replace(needs, step_goal=True)
    sleep = rows.get(SLEEP)
    if (
        not sleep
        or not _sleep_relevant(text, needs)
        or health_day(text, now.date()) not in {None, day}
    ):
        return needs, ""
    if sleep["status"] != "available":
        if "换换脑子" in text and not asks_for_measurements(text):
            return needs, sleep_observation(sleep, now)
        return needs, ""
    if not isinstance(baselines, list):
        return needs, ""
    usable = [row for row in baselines if row["status"] == "available" and row.get("mean", 0) > 0]
    if not usable:
        return needs, ""
    baseline = min(usable, key=lambda row: row["days"])
    if baseline["difference"] >= 0:
        return needs, ""
    gap = -baseline["difference"] / baseline["mean"]
    needs = replace(needs, sleep_gap=gap)
    # Explicit health questions are rendered by the existing verified reply path.
    if asks_for_measurements(text):
        return needs, ""
    return needs, sleep_observation(sleep, now, baseline)
