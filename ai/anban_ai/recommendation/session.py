"""Reconstruct the active recommendation task from API11 user turns, without a cache."""

import re
from dataclasses import replace

from ..intent import DISCOVER, PHOTO_BREAK, activity_request
from ..state import TurnState
from ..usage import request_text
from .constraints import Requirements, requirements
from .discovery import CONTINUE
from .experience import split_experiences
from .features import clean, describe

ACTIVITY_REQUEST = re.compile(
    PHOTO_BREAK + "|" + DISCOVER + r"|活动|做点什么|干点?什么|做什么|想做点|换换脑子|"
    r"试试.{0,5}(?:摄影|速写|绘画|运动)|推荐.{0,10}(?:分钟|轻松|室内|户外)"
)
RESET = re.compile(
    r"换个?话题|重新开始|从头开始|只想聊|只想倾诉|结束这次推荐|"
    r"(?:取消|清空|解除|忘掉|不考虑)(?:之前的?|所有|全部|原来[的]?|上次的?)?(?:条件|限制|要求)|"
    r"(?:别|不要|不用|停止)(?:给我)?再?(?:推荐|换一批)(?:了|活动)?(?:[，,。！？!?]|$)"
)
MORE = re.compile(
    r"(?:换|再来|再换|还有|再推荐|再给我)(?:一|两|1|2)?(?:批|个|种|条|项|些|张|其他|别的)"
    r"(?:别的|其他的?|新的?)?(?:活动|方向|选择|推荐|建议|方案|轻松的|简单的|(?:室内|户外|室外)的?)?[吗呢吧呀啊了么？?。！!]*$"
)
BRIDGE = re.compile(
    r"(?:那|这是)?(?:(?:为什么|为啥|怎么选|理由|依据)(?:推荐|选|是)?(?:这|那|刚才|上次|第[一二12])?(?:个|项|条)?(?:活动|的)?|第[一二12]个)[呢呀吗?。!]*"
)
BUDGET = re.compile(
    r"(?:只有|还有|还剩|只剩|有空|空闲|最多|给我).{0,5}(?:分钟|小时|分内)(?=了?(?:[，,。！？!?]|$|空闲|时间))"
)
JOINT_RELEASE = re.compile(
    r"(?:地点(?:和|与|、|以及)强度|强度(?:和|与|、|以及)地点)都?(?:不限|随意|行|可以)"
)
RELEASE = {
    "places": re.compile(
        r"(?:地点|位置|场地)(?:不限|随意|都行)|(?:室外|户外|出楼|出门)也?(?:行|可以)|(?<!不)可以出(?:楼|门)了?|室内外都行"
    ),
    "intensities": re.compile(r"强度(?:不限|随意|都行)"),
    "social": re.compile(r"(?:社交(?:方式)?|人数)(?:不限|随意|都行)|(?:独处|一个人)或?多人都行"),
}
TIME_FREE = re.compile("时间不限|不限时|没有时间限制|取消时间限制|时长不限")
ALLOW = re.compile(
    r"^(?:我)?(?:现在|这次)?(?:可以用|可以带|带了|有了?|也可以用|改成|换成)|也可以了?$"
)
OTHER_CONTEXT = re.compile(
    r"(?:昨天|上周|去年|前天|以前)|(?:同学|室友|朋友|他|她)(?:现在)?(?:还|只)?(?:有|剩|能|想|要|喜欢|不想)"
)


def _task_text(text: str) -> str:
    return "，".join(
        part for part in re.split("[，,。!?；;]", text) if not OTHER_CONTEXT.search(part)
    )


def _adjustment(text: str) -> bool:
    if (
        JOINT_RELEASE.search(text)
        or TIME_FREE.search(text)
        or any(pattern.search(text) for pattern in RELEASE.values())
    ):
        return True
    if BUDGET.search(text) or re.fullmatch(
        r"(?:那就|改成|现在有?)?[\d一二三四五六七八九十两半]+(?:分钟|小时)了?", text
    ):
        return True
    if not re.fullmatch(
        r"(?:那|我|现在|这次|还是)*(?:换成|改成|只要|只想|留在|不想|不要|不用|没带|没有|别推荐|可以用|在|想要|有).{1,12}"
        r"|(?:室内|室外|户外|低强度|独处|一个人|轻松|不出楼)(?:一点|的|吧)?",
        text,
    ):
        return False
    f = describe(text, "")
    return bool(f.places or f.social or f.intensities or f.materials or f.topics)


CHECK_IN = "你现在感觉怎么样？"


def answering_check_in(history: list[dict], text: str) -> bool:
    """A short self-report resumes only a recommendation that asked for it."""
    if not history or history[-1]["role"] != "assistant":
        return False
    last = history[-1]["text"]
    if not any(CHECK_IN + "\n" + intro in last for intro in ("可以试试「", "可以从中选一个。")):
        return False
    cue = TurnState.parse(text).reports.get("精力")
    return bool(
        cue
        and re.fullmatch(
            r"(?:其实|我|现在|感觉|还|今天)*" + re.escape(cue) + r"[的了呀。！!]*", clean(text)
        )
    )


def continuing(text: str) -> bool:
    text = clean(text)
    if RESET.search(text):
        return False
    return bool(
        CONTINUE.fullmatch(text) or MORE.search(text) or _adjustment(text.rstrip("。！？?!"))
    )


def previous_requests(history: list[dict], current: str) -> list[str]:
    """Only a contiguous task can supply constraints. Never parse summary/model claims."""
    if RESET.search(current):
        return []
    recent = []
    anchored = False
    for index in reversed(range(len(history))[-24:]):
        turn = history[index]
        if turn["role"] != "user":
            continue
        text = clean(activity_request(request_text(turn["text"])))
        if RESET.search(text):
            # A restart can include the first request of a new task.
            text = RESET.split(text)[-1]
            if ACTIVITY_REQUEST.search(text) or BUDGET.search(text):
                recent.append(text)
                anchored = True
            break
        if not text or BRIDGE.fullmatch(text):
            continue
        text = _task_text(text)
        if ACTIVITY_REQUEST.search(text) or BUDGET.search(text):
            anchored = True
        elif not continuing(text) and not answering_check_in(history[index - 1 : index], text):
            break
        recent.append(text)
    return recent[::-1] if anchored else []


def _merge(old: Requirements, new: Requirements, text: str) -> Requirements:
    """Only carry explicit limits. Energy, interests and other ranking signals are per-turn."""
    required = new.required
    excluded = new.excluded
    unresolved = set(new.unresolved)
    for key, release in RELEASE.items():
        wanted = getattr(required, key)
        banned = getattr(excluded, key)
        if not release.search(text) and not wanted:
            if key in old.unresolved:
                unresolved.add(key)
            previous = getattr(old.required, key)
            if not previous & banned:
                required = replace(required, **{key: previous})
            excluded = replace(excluded, **{key: getattr(old.excluded, key) | banned})

    allowed = describe(" ".join(c for c in re.split("[，,。!?；;]", text) if ALLOW.search(c)), "")
    materials = old.excluded.materials - allowed.materials
    if re.search("材料不限|工具不限|道具不限", text):
        materials = frozenset()
    topics = old.excluded.topics - allowed.topics
    excluded = replace(
        excluded, materials=excluded.materials | materials, topics=excluded.topics | topics
    )
    refusals = []
    for clause in old.refusals:
        features = describe(clause, "")
        if features.topics & allowed.topics or features.materials & allowed.materials:
            continue
        refusals.append(clause)
    minutes = new.minutes
    if minutes is None and not TIME_FREE.search(text):
        minutes = old.minutes
        if "time" in old.unresolved:
            unresolved.add("time")
    exclusive = new.exclusive
    if not new.required.topics and not re.search("类别不限|类型不限|换个方向", text):
        exclusive = old.exclusive - excluded.topics
    return replace(
        new,
        minutes=minutes,
        unresolved=frozenset(unresolved),
        required=required,
        excluded=excluded,
        refusals=(*refusals, *new.refusals),
        exclusive=exclusive,
    )


def _turn(filters: dict, ctx: dict, old: Requirements | None) -> Requirements:
    text = clean(filters.get("description", ""))
    if old:
        text = _task_text(text)
    text = JOINT_RELEASE.sub("地点不限，强度不限", text)
    description, _ = split_experiences(text)
    for release in RELEASE.values():
        description = release.sub("", description)
    current = requirements(filters | {"description": description}, ctx)
    return _merge(old, current, text) if old else current


def resolve(filters: dict, context: dict, previous: list[str]) -> Requirements:
    """Combine user requests before applying this turn's time window exactly once."""
    old = None
    for text in previous:
        old = _turn({"description": text}, {"now": context["now"]}, old)
    current = _turn(filters, context | {"scene": {}}, old)
    return current.with_scene(context.get("scene", {}), context["now"])
