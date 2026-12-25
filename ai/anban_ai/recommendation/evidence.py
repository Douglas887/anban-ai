"""Render recommendation claims from typed, request-local evidence only."""

import re
from dataclasses import dataclass
from datetime import datetime

from ..memory import active_memories
from .constraints import NEGATIVE, Requirements, clauses
from .features import Features, describe
from .rules import RELATED, TOPICS

# UI labels are fixed vocabulary. Never interpolate a free-text memory or feedback.
LABEL = {k: terms[0] for k, terms in TOPICS.items()}
LABEL.update(
    walk="散步",
    sketch="速写",
    music="音乐",
    relax="放松",
    plan="规划",
    cycling="骑行",
    reading="阅读",
    basketball="篮球",
)
PLACE = {
    "classroom": "教室",
    "dorm": "宿舍",
    "library": "图书馆",
    "indoor": "室内",
    "outdoor": "户外",
}
UNATTRIBUTED = re.compile(
    r"如果|要是|假如|[?？]|室友|同学|朋友|别人|他喜欢|她喜欢|你喜欢|是否|据说|可能|也许"
)
REJECTED = re.compile(r"不再|不太|不怎么|讨厌|反感|不感兴趣|不爱|取消|撤回|忘掉|不适合")


@dataclass(frozen=True)
class Fact:
    source: str
    text: str


@dataclass
class Profile:
    topics: dict[str, str]
    avoided: set[str]
    places: dict[str, str]


def _applies(part: str, scene: str, now: datetime) -> bool:
    scopes = {
        "课间": scene == "class_break",
        "午休": scene == "lunch_break",
        "自习时": scene == "self_study",
        "周末": now.weekday() >= 5,
        "早上": 5 <= now.hour < 10,
        "晚上": 18 <= now.hour < 24,
    }
    return all(valid for key, valid in scopes.items() if key in part)


def profile(ctx: dict, filters: dict, scene: str) -> Profile:
    """Keep the strongest available source for each label, never the raw statement."""
    now = datetime.fromisoformat(ctx["now"])
    lines = [("memory", m["content"]) for m in active_memories(ctx.get("memories", []), now)]
    lines.extend(("preferences", p) for p in ctx.get("preferences", []))
    lines.extend(("request", p) for p in filters.get("interests", []))
    result = Profile({}, set(), {})
    for source, line in lines:
        if UNATTRIBUTED.search(line):
            continue
        applicable = [part for part in clauses(line) if _applies(part, scene, now)]
        # A confirmed scoped exception overrides the general clause in the same memory.
        if (
            source == "memory"
            and len(applicable) == 2
            and applicable[0].startswith("平时")
            and re.match("课间|午休|自习时|周末|早上|晚上", applicable[1])
        ):
            applicable = applicable[1:]
        for part in applicable:
            part = re.sub("不想出楼|不出楼|不出门|不去户外|不想去户外", "室内", part)
            f = describe(part, "")
            if NEGATIVE.search(part) or REJECTED.search(part) or "不推荐" in part:
                result.avoided.update(f.topics)
                continue
            if source == "memory" and not (
                re.search("喜欢|偏好|感兴趣|爱好|优先|倾向|偏爱", part)
                or any(part in (k, *terms) for k, terms in TOPICS.items())
            ):
                continue
            result.topics.update(dict.fromkeys(f.topics, source))
            result.places.update(dict.fromkeys(f.places, source))
    for key in result.avoided.copy():
        if result.topics.get(key) == "request":
            result.avoided.remove(key)
        else:
            result.topics.pop(key, None)
    return result


def interest_fact(topics: frozenset[str], prefs: Profile) -> Fact | None:
    direct = sorted(topics & prefs.topics.keys())
    if direct:
        key = direct[0]
        source = prefs.topics[key]
        topic = LABEL[key]
        reason = {
            "request": f"符合本次指定的{topic}方向。",
            "memory": f"{topic}是你已确认的兴趣之一。",
            "preferences": f"这与你的{topic}偏好相符。",
        }[source]
        return Fact(source, reason)
    for origin in sorted(prefs.topics):
        for target in sorted(topics):
            if not any({origin, target} <= cluster for cluster in RELATED):
                continue
            if {origin, target} == {"photo", "sketch"}:
                text = f"{LABEL[origin]}和{LABEL[target]}都可以练习观察和构图。"
            elif {origin, target} == {"photo", "walk"}:
                text = f"从{LABEL[origin]}延伸到{LABEL[target]}，可以继续观察身边的景物。"
            else:
                text = f"可以从{LABEL[origin]}这个方向延伸到{LABEL[target]}。"
            return Fact(prefs.topics[origin], text)
    return None


def facts_for(
    duration: int,
    f: Features,
    req: Requirements,
    prefs: Profile,
    feedback: Fact | None,
    extra: Fact | None = None,
) -> tuple[Fact, ...]:
    """Time and budget stay distinct. Only name attributes the template establishes."""
    facts = [Fact("template", f"预计用时{duration}分钟。")]
    if req.minutes:
        facts.append(Fact(req.time_source, f"符合{req.minutes}分钟的时间限制。"))
    specific = []
    if req.step_goal and "walk" in f.topics:
        specific.append(Fact("health.steps", "步行能配合你本次的步数目标。"))
    if req.sleep_gap and f.intensities == {"low"}:
        specific.append(
            Fact("health.sleep_duration", "睡眠时长比个人近期平均值短，优先提供低强度选项。")
        )
    if req.required.places:
        place = next(PLACE[k] for k in PLACE if k in req.required.places)
        specific.append(Fact("request", f"可以在{place}完成。"))
    elif prefs.places and prefs.places.keys() <= f.places:
        key = next(k for k in PLACE if k in prefs.places)
        specific.append(Fact(prefs.places[key], f"地点符合你偏好的{PLACE[key]}环境。"))
    interest = interest_fact(f.topics, prefs)
    requested = sorted(f.topics & req.required.topics)
    if requested and not (interest and interest.source == "request"):
        specific.append(Fact("request", f"符合本次提到的{LABEL[requested[0]]}方向。"))
    elif interest:
        specific.append(interest)
    elif req.explore and not extra:
        specific.append(Fact("request", "可以作为这次探索兴趣的一个选项。"))
    if extra:
        specific.insert(0, extra)
    if feedback:
        specific.insert(0, feedback)
    if req.required.social == {"solo"}:
        specific.append(Fact("request", "一个人就能完成。"))
    if (req.energy == "low" or req.required.intensities == {"low"}) and f.intensities == {"low"}:
        specific.append(Fact("request", "活动强度较低。"))
    return tuple(facts + specific[:2])
