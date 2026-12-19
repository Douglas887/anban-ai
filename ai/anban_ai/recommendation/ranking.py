"""Deterministic screening, evidence-weighted scores and greedy diversity selection."""

import re
from dataclasses import dataclass
from datetime import datetime
from statistics import mean

from .constraints import NEGATIVE, Requirements, clauses, requirements
from .features import Features, clean, describe, tags
from .rules import RELATED, TOPICS, WEIGHTS


@dataclass(frozen=True)
class Ranked:
    template_id: str
    activity: dict
    features: Features
    parts: dict[str, float]
    reasons: tuple[str, ...]

    @property
    def score(self) -> float:
        total = sum(WEIGHTS[k] for k in self.parts)
        return 100 * sum(WEIGHTS[k] * v for k, v in self.parts.items()) / total if total else 0


def _affinity(topic: str, features: Features) -> float:
    if topic in features.topics:
        return 1
    return 0.5 if any(topic in cluster and cluster & features.topics for cluster in RELATED) else 0


def _preferences(ctx: dict, filters: dict, scene: str) -> tuple[set, set, set]:
    now = datetime.fromisoformat(ctx["now"])
    preferences = [*ctx.get("preferences", []), *filters.get("interests", [])]
    for memory in ctx.get("memories", []):
        if memory["status"] != "active" or datetime.fromisoformat(memory["confirmed_at"]) > now:
            continue
        if memory.get("valid_until") and datetime.fromisoformat(memory["valid_until"]) <= now:
            continue
        preferences.append(memory["content"])
    interests, avoided, places = set(), set(), set()
    for line in preferences:
        for part in clauses(line):
            if "课间" in part and scene != "class_break":
                continue
            part = re.sub("不想出楼|不出楼|不出门|不去户外|不想去户外", "室内", part)
            features = describe(part, "")
            if NEGATIVE.search(part):
                avoided.update(features.topics)
            else:
                interests.update(features.topics)
                places.update(features.places)
    return interests - avoided, avoided, places


def _opinions(
    feedback: list[dict], history: list[dict], titles: set[str]
) -> list[tuple[str, float]]:
    statements = [
        item["entry"].get("text", "")
        for item in feedback
        if item["entry"].get("allow_personalization") is True
    ]
    statements.extend(t["text"] for t in history if t["role"] == "user")
    results = []
    for line in statements:
        if re.search(r"如果|要是|假如|[?？]|室友|同学|朋友|别人|他喜欢|她喜欢|你喜欢|是否", line):
            continue
        for part in clauses(line):
            explicit = [name for name in titles if name in part]
            topics = tags(part, TOPICS)
            if len(explicit) > 1 or len(topics) > 1 or not (explicit or topics):
                continue
            if re.search("不太?喜欢|没意思|讨厌|不适合|太难|没用", part):
                vote = 0
            elif re.search("喜欢|很投入|有意思|很享受|不错|很有趣|很满意", part):
                vote = 1
            else:
                continue
            target = "title:" + explicit[0] if explicit else "topic:" + next(iter(topics))
            results.append((target, vote))
    return results


def _energy_fit(energy: str, features: Features) -> float:
    if len(features.intensities) != 1:
        return 0.5
    level = next(iter(features.intensities))
    if energy == "low":
        return {"high": 0, "medium": 0.5, "low": 1}[level]
    if energy == "medium":
        return 0.5 if level == "high" else 1
    return 1


def _evaluate(
    t: dict,
    f: Features,
    req: Requirements,
    preferences: tuple,
    opinions: list,
    recent: str,
) -> Ranked:
    interests, avoided, places = preferences
    parts = {}
    reasons = []
    title = clean(t["title"])
    duration = t["duration_minutes"]
    goals = req.required.topics
    needs = [_affinity(k, f) for k in sorted(goals)]
    if req.step_goal:
        needs.append(float("walk" in f.topics))
    if needs:
        parts["need"] = mean(needs)
        if parts["need"] == 1:
            reasons.append("符合你本轮指定的活动方向。")
    affinity = [_affinity(k, f) for k in sorted(interests)]
    direction = {1: "familiar", 0.5: "related", 0: "discovery"}[max(affinity, default=0)]
    if affinity or places or avoided:
        matches = list(affinity)
        if places:
            matches.append(float(places <= f.places))
            if places <= f.places and "indoor" in places:
                reasons.append("符合你偏好的室内场景。")
        if avoided:
            matches.append(0 if avoided & f.topics else 0.5)
        parts["interest"] = mean(matches)
        if direction == "familiar":
            reasons.append("匹配已提供的兴趣方向。")
    if req.energy:
        parts["energy"] = _energy_fit(req.energy, f)
        if req.energy == "low" and f.intensities == {"low"}:
            reasons.append("活动强度较低。")
    if req.minutes:
        parts["time"] = 0.5 + 0.5 * (duration / req.minutes)
        reasons.append(f"可在{req.minutes}分钟的时限内完成。")
    if req.scene != "unknown" or req.required.places or req.required.social:
        fit = 0.5
        if req.required.places or req.required.social or req.scene == "self_study":
            fit = 1
        elif req.scene in {"class_break", "lunch_break"}:
            fit = 1 if duration <= 5 and "high" not in f.intensities else 0.5
        parts["scene"] = fit
    if opinions:
        targets = {"title:" + title} | {"topic:" + topic for topic in f.topics}
        votes = [vote for key, vote in opinions if key in targets]
        parts["feedback"] = mean(votes) if votes else 0.5
        if votes and parts["feedback"] == 1:
            reasons.append("与你明确表示喜欢的活动相符。")
    if interests or req.explore or recent:
        fresh = {"familiar": 1, "related": 0.5, "discovery": 0}[direction] if interests else 1
        if req.explore:
            fresh = {"familiar": 0, "related": 0.5, "discovery": 1}[direction]
        parts["novelty"] = 0 if title in recent else fresh
    if not reasons:
        reasons.append(f"这项活动预计需要{duration}分钟，可按自己的节奏尝试。")
    activity = {k: t[k] for k in ("title", "instructions", "duration_minutes", "category_id")}
    activity.update(direction=direction, rationale="".join(reasons[:2]))
    if len(f.intensities) == 1:
        activity["intensity"] = next(iter(f.intensities))
    if len(f.places & {"indoor", "outdoor"}) == 1:
        activity["scene"] = "indoor" if "indoor" in f.places else "outdoor"
    if f.materials:
        activity["materials"] = sorted(f.materials)
    return Ranked(t["id"], activity, f, parts, tuple(reasons))


def _similarity(a: Ranked, b: Ranked) -> float:
    if a.activity["category_id"] == b.activity["category_id"]:
        return 1
    return 0.5 if a.features.topics & b.features.topics else 0


def rank(
    templates: list[dict],
    filters: dict,
    context: dict,
    *,
    limit: int = 3,
    feedback: list[dict] | None = None,
    history: list[dict] | None = None,
) -> list[Ranked]:
    req = requirements(filters, context)
    prefs = _preferences(context, filters, req.scene)
    turns = (history or [])[-12:]
    eligible_templates = []
    seen_ids = set()
    seen_content = set()
    for t in sorted(
        templates,
        key=lambda t: (
            t["id"],
            t["title"],
            t["duration_minutes"],
            t["category_id"],
            t["instructions"],
        ),
    ):
        key = clean(t["title"]), clean(t["instructions"])
        if t["id"] in seen_ids or key in seen_content:
            continue
        features = describe(*key, t["category_id"])
        if not req.eligible(t, features):
            continue
        seen_content.add(key)
        seen_ids.add(t["id"])
        eligible_templates.append((t, features))
    titles = {clean(t["title"]) for t, _ in eligible_templates}
    targets = {"title:" + name for name in titles}
    targets.update(
        "topic:" + topic for _, features in eligible_templates for topic in features.topics
    )
    opinions = [vote for vote in _opinions(feedback or [], turns, titles) if vote[0] in targets]
    recent = "\n".join(clean(t["text"]) for t in turns if t["role"] == "assistant")
    if not any(title in recent for title in titles):
        recent = ""
    candidates = [
        _evaluate(t, features, req, prefs, opinions, recent) for t, features in eligible_templates
    ]
    selected = []

    def priority(row: Ranked):
        similarity = max((_similarity(row, old) for old in selected), default=0)
        return (
            -(row.score - 20 * similarity),
            -row.parts.get("need", 0),
            row.activity["duration_minutes"],
            row.template_id,
        )

    while candidates and len(selected) < limit:
        eligible = candidates
        if (
            req.explore
            and len(selected) == limit - 1
            and not any(row.activity["direction"] == "discovery" for row in selected)
        ):
            eligible = [
                r for r in candidates if r.activity["direction"] == "discovery"
            ] or candidates
        best = min(eligible, key=priority)
        selected.append(best)
        candidates.remove(best)
    return selected
