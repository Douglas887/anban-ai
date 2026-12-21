"""Deterministic screening, evidence-weighted scores and greedy diversity selection."""

from dataclasses import dataclass
from statistics import mean

from ..usage import Usage, request_text
from .constraints import Requirements
from .discovery import Discovery, discovery, explicit_interests, pool_for_step
from .evidence import Fact, Profile, facts_for, profile
from .experience import Opinion, assessment, opinions, requested_experience
from .features import Features, clean, describe
from .rules import RELATED, WEIGHTS
from .session import previous_requests, resolve


@dataclass(frozen=True)
class Ranked:
    template_id: str
    activity: dict
    features: Features
    parts: dict[str, float]
    facts: tuple[Fact, ...]

    @property
    def reasons(self) -> tuple[str, ...]:
        return tuple(f.text for f in self.facts)

    @property
    def score(self) -> float:
        total = sum(WEIGHTS[k] for k in self.parts)
        return 100 * sum(WEIGHTS[k] * v for k, v in self.parts.items()) / total if total else 0


def _affinity(topic: str, features: Features) -> float:
    if topic in features.topics:
        return 1
    return 0.5 if any(topic in cluster and cluster & features.topics for cluster in RELATED) else 0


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
    preferences: Profile,
    paths: Discovery,
    votes: list[Opinion],
    goal: str | None,
    recent: str,
) -> Ranked:
    interests, avoided, places = preferences.topics, preferences.avoided, preferences.places.keys()
    parts = {}
    feedback_fact = None
    title = clean(t["title"])
    duration = t["duration_minutes"]
    goals = req.required.topics
    needs = [_affinity(k, f) for k in sorted(goals)]
    extra = None
    matched = sorted(paths.goals.keys() & f.topics)
    if paths.goals and not goals and not req.step_goal:
        needs.append(float(bool(matched)))
        if matched:
            extra = Fact("goal", f"这项练习与你的成长目标「{paths.goals[matched[0]]}」相关。")
    if req.step_goal:
        needs.append(float("walk" in f.topics))
    if needs:
        parts["need"] = mean(needs)
    affinity = [_affinity(k, f) for k in sorted(interests)]
    if paths.custom:
        literal = paths.custom_match(title)
        affinity.append(float(literal))
        if literal:
            extra = Fact("custom", "活动名称与本次提供的自定义兴趣相符。")
    direction = {1: "familiar", 0.5: "related", 0: "discovery"}[max(affinity, default=0)]
    if direction == "discovery" and (bridge := paths.bridge(f.topics)):
        direction = "related"
        extra = bridge
    if affinity or places or avoided:
        matches = list(affinity)
        if places:
            matches.append(float(places <= f.places))
        if avoided:
            matches.append(0 if avoided & f.topics else 0.5)
        parts["interest"] = mean(matches)
    if req.energy:
        parts["energy"] = _energy_fit(req.energy, f)
    elif req.sleep_gap:
        # A shorter night gently favors lower effort, without assigning an energy level.
        fit = _energy_fit("low", f)
        parts["energy"] = 0.5 + (fit - 0.5) * req.sleep_gap
    if req.minutes:
        parts["time"] = 0.5 + 0.5 * (duration / req.minutes)
    if req.scene != "unknown" or req.required.places or req.required.social:
        fit = 0.5
        if req.required.places or req.required.social or req.scene == "self_study":
            fit = 1
        elif req.scene in {"class_break", "lunch_break"}:
            fit = 1 if duration <= 5 and "high" not in f.intensities else 0.5
        parts["scene"] = fit
    if votes:
        parts["feedback"], feedback_fact = assessment(votes, title, f.topics, goal)
    if interests or req.explore or recent:
        fresh = {"familiar": 1, "related": 0.5, "discovery": 0}[direction] if interests else 1
        if req.explore:
            fresh = {"familiar": 0, "related": 0.5, "discovery": 1}[direction]
        parts["novelty"] = 0 if title in recent else fresh
    facts = facts_for(duration, f, req, preferences, feedback_fact, extra)
    activity = {k: t[k] for k in ("title", "instructions", "duration_minutes", "category_id")}
    activity.update(direction=direction, rationale="".join(fact.text for fact in facts))
    if len(f.intensities) == 1:
        activity["intensity"] = next(iter(f.intensities))
    if len(f.places & {"indoor", "outdoor"}) == 1:
        activity["scene"] = "indoor" if "indoor" in f.places else "outdoor"
    if f.materials:
        activity["materials"] = sorted(f.materials)
    return Ranked(t["id"], activity, f, parts, facts)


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
    needs: Requirements | None = None,
    growth_goals: list[str] | None = None,
) -> list[Ranked]:
    text = filters.get("description", "")
    usage = Usage.parse(context, text, history)
    previous = []
    if needs is None and not usage.sources & {"history", "all"}:
        previous = previous_requests(history or [], text)
    if usage.restricted:
        context = usage.context(context)
        history = []
        filters = filters | {"description": request_text(text)}
        if usage.feedback:
            feedback = []
    req = needs or resolve(filters, context, previous)
    prefs = profile(context, filters, req.scene)
    if req.explore:
        for topic in explicit_interests(filters.get("description", ""), context):
            if topic not in prefs.avoided:
                prefs.topics[topic] = "request"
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
    observations = opinions(
        feedback or [],
        turns,
        {clean(t["title"]) for t in templates},
        filters.get("description", ""),
    )
    votes = [v for v in observations if v.target in targets]
    paths = discovery(
        context,
        filters,
        prefs,
        observations,
        [] if usage.profile else growth_goals or [],
        req.explore,
    )
    recent = "\n".join(clean(t["text"]) for t in turns if t["role"] == "assistant")
    if not any(title in recent for title in titles):
        recent = ""
    goal = requested_experience(filters.get("description", ""))
    candidates = [
        _evaluate(t, features, req, prefs, paths, votes, goal, recent)
        for t, features in eligible_templates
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
        if req.explore:
            eligible = pool_for_step(candidates, selected, limit, filters.get("description", ""))
        best = min(eligible, key=priority)
        selected.append(best)
        candidates.remove(best)
    return selected
