"""Bind an explicit evaluation to one activity without creating a preference."""

import re
from dataclasses import dataclass
from statistics import mean

from ..memory import PRIVATE, WITHDRAW
from .constraints import clauses
from .evidence import UNATTRIBUTED, Fact
from .features import clean, tags
from .rules import TOPICS

# Match the whole evaluation before looking for activity aliases. In particular,
# 放松 is also a topic and 没有意思 contains 有意思.
EVALUATION = re.compile(
    r"(?P<negative>不再喜欢|讨厌|反感|无聊|太难|太复杂|不适合|没用|没劲|"
    r"(?:不|没(?:有)?)(?:太|怎么|那么|什么|很|能|让人|让我|使我)?"
    r"(?:喜欢|爱好|感兴趣|有?意思|有?趣|投入|更?放松|有?成就感|享受|满意|好玩))"
    r"|(?P<neutral>没(?:有)?(?:什么)?变化|没什么感觉|一般般)"
    r"|(?P<relax>(?:更加?|很|挺|特别|让我|使我|感觉)放松|放松了)"
    r"|(?P<engaged>(?:很|更|挺|特别|非常|比较|让我)投入|投入其中)"
    r"|(?P<achievement>(?:带来|获得|很有|有|收获|感到)(?:了)?成就感)"
    r"|(?P<quality>有意思|有趣|很享受|不错|很满意|很好玩|很棒)"
    r"|(?P<preference>喜欢|感兴趣|偏爱)"
)
DOUBTFUL = re.compile(
    r"不是不|不是没|并非不|并非没|不一定|不确定|谈不上|说不上|好像|似乎|听说|据说|"
    r"不算|未必|难说|他说|她说|别人|他觉得|她觉得|你觉得|假设|假如|[吗？?“”「」]|么$|"
    r"希望|想要|想试|想找|想做|推荐|下次|或许|应该会|会不会|说不定|(?:^|让)[他她你]"
)
DESCRIPTIONS = {
    "relax": "感到放松",
    "engaged": "很投入",
    "achievement": "有成就感",
    "preference": "表达了兴趣",
    "quality": "给出了正面评价",
}


@dataclass(frozen=True)
class Opinion:
    target: str
    score: float
    dimensions: frozenset[str]
    source: str


def visible_feedback(items: list[dict], *, completed_only: bool = False) -> list[dict]:
    """Resolve revisions *before* checking consent. Never pass through business IDs."""
    latest = {}
    for item in items:
        key, version = item["id"], item["version"]
        entry = item["entry"] if not completed_only or item["outcome"] == "completed" else None
        previous = latest.get(key)
        if previous is None or version > previous[0]:
            latest[key] = (version, entry)
        elif version == previous[0] and entry != previous[1]:
            latest[key] = (version, None)
    return [
        {"entry": {"text": entry["text"], "allow_personalization": True}}
        for _, entry in latest.values()
        if entry and entry["allow_personalization"] and entry.get("text")
    ]


def _read(text: str, source: str, titles: set[str]) -> list[Opinion]:
    text = clean(text)
    if PRIVATE.search(text) or WITHDRAW.search(text) or UNATTRIBUTED.search(text):
        return []
    by_target = {}
    previous = None
    for part in clauses(text):
        prior, previous = previous, None
        if DOUBTFUL.search(part):
            continue
        matches = list(EVALUATION.finditer(part))
        if not matches:
            continue
        subject = EVALUATION.sub(" ", part)
        # Unparsed negation may change the meaning of the entire statement.
        if re.search("不|未|没|无|别|避免|拒绝", subject):
            continue
        names = [title for title in titles if title in subject]
        topics = tags(subject, TOPICS)
        if len(names) > 1 or len(topics) > 1:
            continue
        if names or topics:
            key = "title:" + names[0] if names else "topic:" + next(iter(topics))
        elif prior and re.fullmatch(r"(?:也|又|却|还是|真的|很|挺|\s)+", subject):
            key = prior
        else:
            continue
        previous = key
        by_target.setdefault(key, set()).update(m.lastgroup for m in matches)
    result = []
    for key, dimensions in by_target.items():
        positive = dimensions & DESCRIPTIONS.keys()
        if positive and "negative" in dimensions:
            continue
        score = 1 if positive else (0 if "negative" in dimensions else 0.5)
        result.append(Opinion(key, score, frozenset(positive), source))
    return result


def split_experiences(text: str) -> tuple[str, str]:
    """Keep retrospective clauses out of current requests, preserving explicit limits."""
    requests, reports = [], []
    for part in re.split(r"[,，。!！;；\n]", text):
        match = EVALUATION.search(part)
        if (
            match
            and match.lastgroup != "preference"
            and re.fullmatch(r"[了啦啊呀的呢吧]*", part[match.end() :].strip())
            and not re.search(
                r"分钟|小时|秒|只能|必须|不想|不要|别|排除|不喜欢|没有(?:带|手机|纸|笔|耳机)|留在|要求|只想|想做|想去|但|不过",
                part,
            )
            and _read(part, "current", set())
        ):
            reports.append(part)
        else:
            requests.append(part)
    return ",".join(requests), ",".join(reports)


def requested_experience(text: str) -> str | None:
    goals = {"放松": "relax", "投入": "engaged", "成就感": "achievement"}
    requested = {
        goal
        for part in clauses(text)
        if not re.search(r"不|没|别|上次|刚才|如果|假设", part)
        for label, goal in goals.items()
        if re.search(r"(?:想|希望|需要|追求|为了|来点).{0,8}" + label, part)
    }
    return next(iter(requested)) if len(requested) == 1 else None


def opinions(feedback: list[dict], turns: list[dict], titles: set[str], text: str) -> list[Opinion]:
    votes = []
    for item in feedback:
        entry = item["entry"]
        if entry.get("allow_personalization") is True:
            votes.extend(_read(entry.get("text", ""), "feedback", titles))
    # API11 turns have order, T14 entries have no timestamp.
    latest = {}
    for turn in turns:
        if turn["role"] == "user":
            for vote in _read(turn["text"], "history", titles):
                latest[vote.target] = vote
    _, reports = split_experiences(text)
    for vote in _read(reports, "current", titles):
        latest[vote.target] = vote
    return [v for v in votes if v.target not in latest] + list(latest.values())


def assessment(
    votes: list[Opinion], title: str, topics: frozenset[str], goal: str | None
) -> tuple[float, Fact | None]:
    keys = {"title:" + title} | {"topic:" + topic for topic in topics}
    matches = [v for v in votes if v.target in keys]
    if not matches:
        return 0.5, None
    # Unrelated positive experiences retain half their lift over neutral.
    score = mean(
        0.75 if goal and v.score == 1 and goal not in v.dimensions else v.score for v in matches
    )
    if any(v.score != 1 for v in matches):
        return score, None
    # No inferred chronology or long-term claim. Only fixed, verifiable labels.
    vote = min(
        matches, key=lambda v: (goal not in v.dimensions, v.source, sorted(v.dimensions), v.target)
    )
    dimension = (
        goal if goal in vote.dimensions else next(d for d in DESCRIPTIONS if d in vote.dimensions)
    )
    origin = {"feedback": "获准使用的反馈", "history": "这段对话", "current": "本轮对话"}[
        vote.source
    ]
    return score, Fact(
        vote.source, f"你在{origin}中提到，体验这类活动时{DESCRIPTIONS[dimension]}。"
    )
