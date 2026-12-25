"""API11 retains Turn.text, not the card or its original scoring inputs."""

import re
from dataclasses import dataclass

from .constraints import NEGATIVE, UNSUPPORTED
from .discovery import CHANGE, CHOOSE_TOPIC, CONTINUE
from .evidence import LABEL, PLACE, REJECTED, interest_fact, profile
from .features import clean, describe, duration_seconds
from .session import previous_requests, resolve

_HEADER = re.compile(r"(?m)^(?:可以试试|可以从中选一个。)(?=「|\n「)")
_ITEM = re.compile(r"「([^「」\n]{1,80})」[（(]([1-9]\d{0,3})\s*分钟[）)]")
_ORDINAL = re.compile(r"第\s*([一二两三四五六七八九十\d]+)")
_CLARIFY = "你想了解哪一项的推荐理由？"
_MISSING = "我无法确认你指的是哪条推荐。可以把活动名称和当时的建议发给我吗？"


@dataclass(frozen=True)
class Option:
    title: str
    minutes: int
    note: str


def introduction(cards: list[dict], after_text: bool):
    yield ("\n" if after_text else "") + ("可以试试" if len(cards) == 1 else "可以从中选一个。\n")
    for index, card in enumerate(cards):
        data = card["data"]
        minutes = data["duration_minutes"]
        note = re.sub(rf"^预计用时{minutes}分钟[。，,]", "", data["rationale"])
        yield ("\n" if index else "") + f"「{data['title']}」（{minutes} 分钟）。{note}"


def _options(text: str) -> list[Option]:
    headers = list(_HEADER.finditer(text))
    if not headers:
        return []
    section = text[headers[-1].end() :].lstrip()
    matches = list(_ITEM.finditer(section))
    if not matches or matches[0].start() or len(matches) > 2:
        return []
    options = []
    for i, m in enumerate(matches):
        title = m[1]
        if UNSUPPORTED.search(title) or not re.fullmatch(r"[\w ·、，：—-]+", title):
            return []
        seconds = duration_seconds(title)
        if seconds is None or (seconds and sum(seconds) != 60 * int(m[2])):
            return []
        end = matches[i + 1].start() if i + 1 < len(matches) else len(section)
        options.append(Option(title, int(m[2]), section[m.end() : end]))
    return options


def _previous(history: list[dict]) -> tuple[list[Option], int | None, bool]:
    """Stop at unrelated replies. A clarification may bridge one more user turn."""
    turns = history[-8:]
    clarifying = False
    for i in reversed(range(len(turns))):
        turn = turns[i]
        if turn["role"] != "assistant":
            continue
        # An explanation and a fresh recommendation may share one API11 turn.
        if not _HEADER.search(turn["text"]):
            if turn["text"].startswith(_CLARIFY):
                clarifying = True
                continue
            if turn["text"].startswith("上条建议中，"):
                continue
        request = turns[i - 1] if i else {}
        index = len(history) - len(turns) + i - 1 if request.get("role") == "user" else None
        return _options(turn["text"]), index, clarifying
    return [], None, False


def is_followup(text: str, history: list[dict]) -> bool:
    if not history:
        return False
    options, _, clarifying = _previous(history)
    if not options:
        return False
    if clarifying and (
        re.fullmatch(r"(?:我指的是|我是说)?第?[一二12](?:个|项|张)?[。！]?", text.strip())
        or any(text.strip() == o.title for o in options)
    ):
        return True
    return bool(
        re.fullmatch(
            r"(?:那|这是)?(?:为什么(?:选这个)?|为啥|理由呢|依据呢|怎么选的)[呢啊？?。]*",
            text.strip(),
        )
        or (
            re.search("为什么|为啥|理由|依据|怎么选|适合我", text)
            and (_ORDINAL.search(text) or any(o.title in text for o in options))
        )
    )


def direction_request(text: str, history: list[dict]) -> tuple[str, str]:
    """Resolve a short direction choice using validated labels, never replay card text."""
    line = clean(text)
    same = CONTINUE.fullmatch(line)
    if not same and not CHANGE.fullmatch(line):
        return text, ""
    options, _, _ = _previous(history)
    if not options and not same:
        return text, ""
    topics = {topic for option in options for topic in describe(option.title, "").topics}
    if same:
        if len(topics) != 1:
            return text, CHOOSE_TOPIC
        return f"只推荐{LABEL[next(iter(topics))]}活动", ""
    return text + "".join("，不要" + LABEL[t] for t in sorted(topics)), ""


def explain(text: str, history: list[dict], context: dict) -> str:
    """Treat an intro as a quote. Never replay arbitrary historical rationale or health data."""
    options, origin, clarifying = _previous(history)
    if not options:
        return _MISSING
    ordinals = _ORDINAL.findall(clean(text))
    if clarifying and re.fullmatch(r"[一二12]", text.strip()):
        ordinals = [text.strip()]
    named = [o for o in options if o.title in text]
    if re.search(r"「[^」]+」|“[^”]+”|《[^》]+》", text) and not named:
        return _MISSING
    if ordinals:
        index = {"一": 0, "1": 0, "二": 1, "两": 1, "2": 1}.get(ordinals[0])
        if len(ordinals) != 1 or index is None or index >= len(options):
            return _MISSING
        target = options[index]
        if named and target not in named:
            return _MISSING
    elif len(named) == 1:
        target = named[0]
    else:
        mentioned = describe(text, "").topics
        subject = re.search(r"(?:为什么|为何|为啥).{0,6}推荐(?:给我)?([^，,？?。！!]+)", text)
        if (
            subject
            and not mentioned
            and not re.match(r"(?:这|那|刚才|上次|它|的|活动|给我|呢|啊|呀)", subject[1].strip())
        ):
            return _MISSING
        if mentioned:
            matching = [o for o in options if mentioned & describe(o.title, "").topics]
            if not matching:
                return _MISSING
            options = matching
        if len(options) > 1:
            return _CLARIFY + "、".join(f"「{o.title}」" for o in options)
        target = options[0]

    # Use the previous user's stated budget, never substitute today's scene or health.
    question = history[origin]["text"] if origin is not None else ""
    earlier = previous_requests(history[:origin], question) if origin is not None else []
    req = resolve({"description": question}, {"now": context["now"]}, earlier)
    if req.minutes is not None and not req.ambiguous and target.minutes > req.minutes:
        return "上条建议标注的用时超过了当时的时间限制，我无法确认它符合你的要求。"
    answer = f"上条建议中，「{target.title}」预计用时{target.minutes}分钟。"
    reasons = []
    if req.minutes and not req.ambiguous:
        reasons.append(f"这符合你当时提出的{req.minutes}分钟时限。")
    for key, place in PLACE.items():
        if key in req.required.places and f"在{place}完成" in target.note:
            reasons.append(f"这项活动可以在你当时指定的{place}完成。")
            break
    if not NEGATIVE.search(text) and not REJECTED.search(text):
        current = profile(context, {}, context.get("scene", {}).get("scene", "unknown"))
        topics = describe(target.title, "").topics
        fact = interest_fact(topics, current)
        if fact and fact.text in target.note:
            reasons.append(fact.text)
        for key in sorted(topics & req.required.topics):
            if f"本次提到的{LABEL[key]}方向" in target.note:
                reasons.append(f"你当时明确提到了{LABEL[key]}这个方向。")
                break
    if re.search("心率|步数|睡眠|手环|健康|设备", text):
        reasons.append("仅凭这段记录，我无法确认当时采用了哪些健康数据。")
    if not reasons:
        reasons.append("现有记录不足，我无法确认当时还有哪些选择依据。")
    return answer + "".join(reasons)
