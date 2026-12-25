"""Choose small, verifiable steps from known interests and reported experiences."""

import re
from collections import defaultdict
from dataclasses import dataclass

from ..memory import PRIVATE, WITHDRAW, candidates
from .evidence import LABEL, REJECTED, UNATTRIBUTED, Fact, Profile
from .experience import Opinion
from .features import clean, describe, tags
from .rules import MATERIALS, RELATED, TOPICS

# Goal names are user-controlled. Map only exact, supported expressions.
GOAL_TOPICS = {
    "观察力": {"photo", "sketch"},
    "创造力": {"sketch", "writing", "photo"},
    "阅读习惯": {"reading"},
    "写作能力": {"writing"},
    "规律运动": {"walk", "running", "stretch", "cycling", "basketball"},
    "放松身心": {"relax", "stretch"},
    "英语水平": {"languages"},
}
RELATED_REQUEST = re.compile(r"相关|关联|从.+延伸|类似|相近|拓展")
CHANGE = re.compile(r"换(?:一)?个方向|换个新方向|换一种方向")
CONTINUE = re.compile(r"(?:我想|想|就)?继续(?:这个|刚才的|上一个)?方向[吧。!！]*")
REVIEW_CHOICE = "你想继续哪个方向，还是换个方向试试？"
CHOOSE_TOPIC = "想继续哪个兴趣方向？可以告诉我活动名称。"


def reply_to_choice(text: str, history: list[dict]) -> str:
    """Only a direct reply to our invitation can turn a short topic into a request."""
    if (
        not history
        or history[-1]["role"] != "assistant"
        or not history[-1]["text"].endswith((REVIEW_CHOICE, CHOOSE_TOPIC))
    ):
        return text
    line = clean(text).rstrip("吧。!！")
    if CHANGE.fullmatch(line):
        return "探索新兴趣"
    name = re.sub(r"^(?:我想|想|就)?继续", "", line).removesuffix("这个方向")
    if any(name in aliases for aliases in TOPICS.values()):
        return f"只推荐{name}活动"
    return text


def explicit_interests(text: str, context: dict) -> set[str]:
    """Use a stated hobby for this request only. No candidate is persisted."""
    if not re.search("喜欢|爱好是|感兴趣|兴趣是", text):
        return set()
    text = clean(text)
    if any(p.search(text) for p in (PRIVATE, WITHDRAW, UNATTRIBUTED)):
        return set()
    # A separate request like “想试试新兴趣” does not qualify a prior self-report.
    statements = re.split(r"[,。;](?=(?:我)?(?:想试试|想探索|只有|请|推荐|帮我))", text)
    entries = candidates(
        [{"role": "user", "text": line} for line in statements if line.strip()],
        {"now": context["now"]},
    )
    return {
        topic
        for entry in entries
        if entry["category"] == "interest" and entry["content"].startswith("喜欢")
        for topic in tags(entry["content"], TOPICS)
    }


def goals_for(names: list[str]) -> dict[str, str]:
    result = {}
    for name in sorted(names):
        label = re.sub(r"^(?:培养|提升|增强|锻炼|提高|养成|坚持)", "", clean(name))
        for topic in GOAL_TOPICS.get(label, ()):
            result.setdefault(topic, label)
    return result


@dataclass(frozen=True)
class Discovery:
    custom: tuple[str, ...]
    experiences: dict[str, str]
    goals: dict[str, str]

    def custom_match(self, title: str) -> bool:
        return any(
            (name in title if not name.isascii() else name in title.split()) for name in self.custom
        )

    def bridge(self, topics: frozenset[str]) -> Fact | None:
        for origin, source in sorted(self.experiences.items()):
            for topic in sorted(topics):
                if origin != topic and any({origin, topic} <= group for group in RELATED):
                    prefix = {"history": "对话", "feedback": "反馈", "current": "本轮描述"}[source]
                    return Fact(
                        source,
                        f"根据{prefix}里对{LABEL[origin]}的正面评价，可以试试相关的{LABEL[topic]}。",
                    )
        return None


def custom_interests(names: list[str]) -> tuple[str, ...]:
    result = []
    for raw in names:
        s = clean(raw)
        if (
            not re.fullmatch(r"[\w ·-]{2,24}", s)
            or any(p.search(s) for p in (PRIVATE, WITHDRAW, UNATTRIBUTED, REJECTED))
            or re.search("不|没|别|喜欢|偏好|讨厌", s)
        ):
            continue
        f = describe(s, "")
        material = any(s == key or s in MATERIALS[key] for key in f.materials)
        if not (f.topics or f.places or f.intensities or f.social or material):
            result.append(s)
    return tuple(dict.fromkeys(result))


def discovery(
    context: dict,
    filters: dict,
    prefs: Profile,
    votes: list[Opinion],
    goals: list[str],
    explore: bool,
) -> Discovery:
    names = [*context.get("preferences", []), *filters.get("interests", [])]
    custom = custom_interests(names)
    experiences = {}
    if explore:
        grouped = defaultdict(list)
        for vote in votes:
            if vote.target.startswith("topic:"):
                grouped[vote.target[6:]].append(vote)
        for topic, group in grouped.items():
            if topic not in prefs.avoided and all(v.score == 1 for v in group):
                experiences[topic] = group[0].source
    return Discovery(custom, experiences, goals_for(goals))


def pool_for_step(rows, selected, limit: int, text: str):
    """Reserve one slot per available direction when three fit. Never relax eligibility."""
    used = {r.activity["direction"] for r in selected}
    groups = defaultdict(list)
    for row in rows:
        if row.parts.get("feedback", 0.5) >= 0.5 and row.activity["direction"] not in used:
            groups[row.activity["direction"]].append(row)
    if not groups:
        return rows
    if not selected and RELATED_REQUEST.search(text) and groups.get("related"):
        return groups["related"]
    if len(selected) == limit - 1 and groups.get("discovery"):
        return groups["discovery"]
    if limit == 2 and not selected and "related" in groups and "discovery" in groups:
        return groups["related"]
    return [r for candidates in groups.values() for r in candidates]
