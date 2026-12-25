import re
from dataclasses import dataclass
from unicodedata import normalize

from ..intent import minutes_in
from .rules import GENTLE, INDOOR, INTENSITIES, MATERIALS, PLACES, SOCIAL, TOPICS


def clean(text: str) -> str:
    return normalize("NFKC", text).strip().casefold()


def tags(text: str, aliases: dict) -> frozenset[str]:
    text = clean(text)
    words = set(re.findall("[a-z]+", text))
    return frozenset(
        k
        for k, terms in aliases.items()
        if any(term in (words if term.isascii() else text) for term in (k, *terms))
    )


@dataclass(frozen=True)
class Features:
    places: frozenset[str]
    intensities: frozenset[str]
    social: frozenset[str]
    materials: frozenset[str]
    topics: frozenset[str]


def describe(title: str, instructions: str, category_id: str = "") -> Features:
    text = clean(title + " " + instructions)
    topics = tags(text + " " + category_id, TOPICS)
    places = tags(text, PLACES)
    if places & INDOOR:
        places = places.union(["indoor"])
    levels = tags(text, INTENSITIES)
    if (
        not levels
        and topics
        and topics <= GENTLE
        and not re.search("爬|跳|运动|比赛|跑|骑行|登山|训练", text)
    ):
        levels = frozenset(["low"])
    return Features(places, levels, tags(text, SOCIAL), tags(text, MATERIALS), topics)


_NUMBER = r"[0-9零一二两三四五六七八九十百半]"
_UNIT = r"(小时|分钟|分内|min(?:utes?)?\b|秒)"
_RANGE = re.compile(rf"{_NUMBER}\s*[-~至到.]\s*{_NUMBER}+\s*{_UNIT}")
_TIME = re.compile(rf"(?<!{_NUMBER})({_NUMBER}+)\s*{_UNIT}")


def duration_seconds(text: str) -> list[int] | None:
    """Return None for ranges or unsupported numbers, [] for no time information."""
    text = clean(text)
    if _RANGE.search(text):
        return None
    values = []
    for number, unit in _TIME.findall(text):
        scale = {"小时": 3600, "秒": 1}.get(unit, 60)
        if number == "半":
            values.append(max(1, scale // 2))
        elif n := minutes_in(number + "分钟"):
            values.append(n * scale)
        elif number == "0":
            values.append(0)
        else:
            return None
    return values


def durations(text: str) -> list[int]:
    return [seconds // 60 for seconds in duration_seconds(text) or []]
