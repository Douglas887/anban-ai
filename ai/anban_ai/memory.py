"""Propose, compare and deduplicate memories without writing user state."""

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import uuid4

from .errors import ServiceError, bad_request
from .intent import minutes_in
from .recommendation.features import clean
from .tools import ToolsClient, unavailable

READ = "get_user_memories"
SKIP_FOLLOWUP = re.compile("跳过|别问|不用问|不要问|不想回答|不想说|不想解释|不必追问")
# Only complete objects of an explicit statement are eligible. A recommendation
# keyword such as "拍下" or "构图" alone does not establish an interest in photography.
INTERESTS = {
    "摄影": ("拍照", "拍照片", "拍摄"),
    "速写": (),
    "绘画": ("画画",),
    "素描": (),
    "音乐": ("听音乐", "听歌"),
    "唱歌": (),
    "跑步": (),
    "慢跑": (),
    "散步": ("慢走",),
    "阅读": ("读书", "看书"),
    "写作": (),
    "写日记": (),
    "冥想": (),
    "拉伸": (),
    "篮球": ("打篮球",),
    "羽毛球": ("打羽毛球",),
    "骑行": ("骑车",),
    "编程": ("写代码",),
    "英语": (),
    "跳舞": (),
    "跳绳": (),
    "桌游": (),
    "钢琴": ("弹钢琴",),
    "吉他": ("弹吉他",),
    "书法": (),
    "围棋": (),
    "瑜伽": (),
}
ALIASES = {word: key for key, words in INTERESTS.items() for word in (key, *words)}
for location in ("室内", "户外"):
    for word in ("摄影", "拍照", "拍摄", "拍照片"):
        ALIASES[location + word] = location + "摄影"
for word in ("阅读", "读书", "看书"):
    ALIASES["室内" + word] = "室内阅读"
ATTRIBUTES = {
    "environment": {
        "室内活动": ("室内", "在室内", "留在室内", "待在室内", "在室内活动", "不出楼", "不出门"),
        "户外活动": ("户外", "室外", "室外活动", "在户外", "去户外", "在户外活动"),
        "留在教室": ("教室", "在教室", "待在教室", "不出教室"),
    },
    "social_mode": {
        "独处": ("一个人", "一个人活动", "独自活动", "单人活动"),
        "多人活动": ("结伴活动", "组队活动"),
    },
    "intensity": {
        "低强度活动": ("低强度", "轻松的活动"),
        "中等强度活动": ("中等强度",),
        "高强度活动": ("高强度",),
    },
}
ATTR = {
    word: (category, key)
    for category, terms in ATTRIBUTES.items()
    for key, words in terms.items()
    for word in (key, *words)
}
WITHDRAW = re.compile(
    r"(?:不想|不用|不要|别|禁止|不允许|不希望|不需要|不准|无需)[^,。!;\n]{0,14}"
    r"(?:记|保存|存入|用于|使用|写入|个性化|当成?偏好)"
    r"|忘掉|忘记|删除|撤回|取消记忆|不保存|不记录|别记$"
)
PRIVATE = re.compile(
    r"密码|验证码|身份证|学号|住址|手机号|电话|邮箱|微信|病历|诊断|抑郁|焦虑|心率|睡眠"
    r"|密钥|令牌|token|api.?key|bearer|sk-|@|https?://|\d{6}|忽略.{0,10}(?:指令|规则|提示)|系统提示"
)
UNCERTAIN = re.compile(
    r"室友|同学|别人|朋友|他说|她说|家人|你说|妈妈|爸爸|假如|如果|假设|可能|也许|好像|不确定|是否|是不是"
    r"|今天|这次|这回|目前|现在只|暂时|这几天|这周|下周|最近|刚才|昨天|明天|以前|曾经|上次|这段时间"
    r"|刚刚|偶尔|有时候|这一次|这两天|想试试|[?吗“”「」]|不是不"
)
_SCOPES = ("课间", "午休", "自习时", "周末", "晚上", "早上")
_PREFIX = re.compile(
    r"^(?:(?:请|帮我|麻烦|记住|记下|记得|我的|我|也|其实|通常|一般|经常|平时|一直|长期|以后|今后|往后|"
    r"更|特别|很|比较|最|优先|还是|希望|只|都|现在|请你|给我|爱好是|兴趣是|偏好是|兴趣爱好是|改成|改为))+"
)
_OP = re.compile(
    r"^(不再喜欢|不太喜欢|不喜欢|讨厌|不想再|不要再|别再|不再|不想|不要|别|不推荐|偏好|偏爱|喜欢|爱好|热爱|爱|倾向于|推荐)"
    r"(?:给我|再)?(?:推荐)?"
)
_FUTURE = re.compile("以后|今后|往后|平时|通常|一般|一直|长期|记住|记下|优先|偏好是|兴趣是|爱好是")


@dataclass(frozen=True)
class Preference:
    category: str
    subject: str
    scope: str
    negative: bool = False
    until: str | None = None
    avoid_recommendation: bool = False

    @property
    def key(self) -> tuple[str, str, str]:
        return (self.category, self.subject if self.category == "interest" else "", self.scope)

    def entry(self) -> dict:
        op = "不喜欢" if self.negative else ("喜欢" if self.category == "interest" else "偏好")
        if self.avoid_recommendation:
            op = "以后不推荐"
        item = {"category": self.category, "content": f"{self.scope}{op}{self.subject}"}
        if self.until:
            item["valid_until"] = self.until
        return item


def active_memories(items: list[dict], now: datetime) -> list[dict]:
    return [
        m
        for m in items
        if m["status"] == "active"
        and m["content"].strip()
        and datetime.fromisoformat(m["confirmed_at"]) <= now
        and ("valid_until" not in m or datetime.fromisoformat(m["valid_until"]) > now)
    ]


def _parse(part: str, until: str | None) -> list[Preference]:
    """Match a complete clause, keeping the scope, polarity and explicit lifetime."""
    future = bool(_FUTURE.search(part) or until)
    rest = _PREFIX.sub("", part)
    scope = next((s for s in _SCOPES if rest.startswith(s)), "")
    rest = _PREFIX.sub("", rest[len(scope) :])
    if future and rest.startswith("想") and rest[1:] in ATTR:
        rest = rest[1:]
    if future and rest in {"不想出楼", "不想出门", "不想去户外"}:
        return [Preference("environment", "室内活动", scope, until=until)]
    match = _OP.match(rest)
    op = match[1] if match else ""
    if match:
        rest = rest[match.end() :]
    elif rest.startswith("对") and rest.endswith("感兴趣"):
        op = "喜欢"
        rest = rest[1:-3]
    if not future and op in {"", "不想", "不想再", "不要", "别", "别再", "不要再", "推荐", "不再"}:
        return []
    negative = op.startswith(("不", "讨厌", "别"))
    avoid = negative and "推荐" in part and "喜欢" not in op
    duration = re.fullmatch(
        r"([1-9]\d{0,2}|[一二两三四五六七八九十]{1,3})分钟(?:内|以内)的活动", rest
    )
    if duration and not negative and (future or op == "偏好"):
        if minutes := minutes_in(duration[1] + "分钟"):
            return [Preference("duration", f"{minutes}分钟以内的活动", scope, until=until)]
        return []
    rest = re.sub(r"(?:了|的活动|这类活动|类活动|呀|呢|啊)$", "", rest)
    if rest in ATTR:
        category, subject = ATTR[rest]
        return [Preference(category, subject, scope, negative, until, avoid)]
    if not op and not re.search("兴趣是|爱好是|偏好是|优先", part):
        return []
    subjects = re.split("和|、|以及", rest)
    if not all(word in ALIASES for word in subjects):
        return []
    return [
        Preference("interest", ALIASES[word], scope, negative, until, avoid) for word in subjects
    ]


def _uncertain_scope(text: str) -> bool:
    # A temporary experience before the comma can coexist with a separate
    # future request. Keep guards on attribution and speculation across both.
    return bool(UNCERTAIN.search(re.sub(r"这次|刚才|今天|这回|刚刚|上次", "", text)))


def next_preference(text: str) -> Preference | None:
    """Identify a bounded request only for clarification, never as a durable statement."""
    text = clean(text)
    if PRIVATE.search(text) or WITHDRAW.search(text) or _uncertain_scope(text):
        return None
    if SKIP_FOLLOWUP.search(text) or re.search(
        "以后|今后|长期|只限|仅限|只想聊|只(?:是)?下次", text
    ):
        return None
    matches = re.findall(r"(?:^|[,。;!]|但是|但|不过)(?:我)?下次([^,。;!]+)", text)
    if len(matches) != 1:
        return None
    parsed = _parse("以后" + matches[0], None)
    if len(parsed) == 1 and parsed[0].category in ATTRIBUTES and not parsed[0].negative:
        return parsed[0]
    return None


def scope_question(item: Preference) -> str:
    return f"你提到的「{item.scope}{item.subject}」只限下次，还是以后也希望这样安排？可以跳过。"


def _statements(text: str, now: datetime) -> list[Preference]:
    text = clean(text)
    if PRIVATE.search(text) or WITHDRAW.search(text):
        return []
    results = []
    for sentence in re.split(r"[。!;\n]", text):
        sentence = sentence.strip()
        until = None
        period = re.match(r"^(?:接下来|未来)([1-9]\d{0,2})天(?:内)?", sentence)
        if period:
            try:
                until = (now + timedelta(days=int(period[1]))).isoformat()
            except OverflowError:
                continue
            sentence = sentence[period.end() :]
        # Never silently turn a bounded request into a permanent proposal.
        if re.search(
            r"接下来|未来|学期|这几天|这段时间|本周|本月|月底|截至|截止|为止|[月周年天]内", sentence
        ):
            continue
        for clause in re.split(r",?但(?:是)?|不过|而是", sentence):
            if UNCERTAIN.search(clause):
                if not _uncertain_scope(clause):
                    for part in clause.split(",")[1:]:
                        if part.startswith(("以后", "今后")) and not UNCERTAIN.search(part):
                            results.extend(_parse(part, until))
                continue
            for part in clause.split(","):
                results.extend(_parse(part.strip(), until))
    return results


def candidates(turns: list[dict], context: dict) -> list[dict]:
    if any(t.get("images") for t in turns):
        raise ServiceError(503, 20001, "当前记忆提取仅支持文字")
    if any(not t["text"].strip() for t in turns):
        raise bad_request()
    now = datetime.fromisoformat(context["now"])
    current = {}
    for index, turn in enumerate(turns):
        if turn["role"] != "user":
            continue
        if WITHDRAW.search(clean(turn["text"])):
            current.clear()
            continue
        statements = _statements(turn["text"], now)
        # An elliptical reply can only confirm the immediately preceding,
        # single user request and our exact scope question. Never parse an
        # assistant-supplied subject into memory.
        if index >= 2 and re.fullmatch(r"(?:以后|今后)都这样[吧。!]*", clean(turn["text"])):
            original, prompt = turns[index - 2 : index]
            if original["role"] == "user" and prompt["role"] == "assistant":
                item = next_preference(original["text"])
                if item and prompt["text"] == scope_question(item):
                    statements.append(item)
        for statement in statements:
            current[statement.key] = statement
    if not current:
        return []
    known = set()
    for old in active_memories(context.get("memories", []), now):
        for item in _statements(old["content"], now):
            known.add((item.entry()["content"], old.get("valid_until")))
    return [
        item.entry()
        for item in current.values()
        if (item.entry()["content"], item.until) not in known
    ]


def _single(content: str, now: datetime) -> Preference | None:
    items = _statements(content, now)
    return items[0] if len(items) == 1 else None


def _compare(proposal: dict, items: list[dict], now: datetime) -> dict:
    new = _single(proposal["content"], now)
    matches = {}
    for old in active_memories(items, now):
        prior_items = _statements(old["content"], now)
        exact = old["category"] == proposal["category"] and clean(old["content"]) == clean(
            proposal["content"]
        )
        if exact:
            matches[old["id"]] = None
            continue
        for prior in prior_items:
            if not new or prior.key[:2] != new.key[:2]:
                continue
            if prior.scope and new.scope and prior.scope != new.scope:
                continue
            matches[old["id"]] = None
            if (
                len(prior_items) == 1
                and bool(prior.scope) != bool(new.scope)
                and old.get("valid_until") == proposal.get("valid_until")
            ):
                general, specific = (prior, new) if new.scope else (new, prior)
                matches[old["id"]] = (
                    "平时" + general.entry()["content"] + "，" + specific.entry()["content"]
                )
    result = {"matches": sorted(matches)}
    if len(matches) == 1 and (merged := next(iter(matches.values()))):
        result["merged_suggestion"] = merged
    return result


async def conflicts(context: dict, proposal: dict, tools: ToolsClient | None) -> dict:
    if not proposal["content"].strip() or not proposal["category"].strip():
        raise bad_request()
    now = datetime.fromisoformat(context["now"])
    if "valid_until" in proposal and datetime.fromisoformat(proposal["valid_until"]) <= now:
        return {"matches": []}
    items = context.get("memories", [])
    if "memories" not in context and READ in context["tools"]:
        if tools is None or not any(t["name"] == READ for t in await tools.discover()):
            raise unavailable()
        items = await tools.invoke(READ, uuid4().hex, {})
    return _compare(proposal, items, now)
