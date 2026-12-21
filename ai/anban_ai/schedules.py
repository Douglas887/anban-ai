"""Parse one Chinese scheduling request into a draft. T08 is the only external read."""

import re
from datetime import UTC, date, datetime, time, timedelta
from unicodedata import normalize
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .errors import ServiceError, bad_request
from .intent import minutes_in
from .security import TaskGrant
from .tools import ToolsClient

READ = "get_personal_events"
NUM = r"(?:[0-9]{1,3}|[零一二两三四五六七八九十]{1,3})"
WEEKDAY = "一二三四五六日天"
DAY = re.compile(
    rf"\d{{4}}-\d{{1,2}}-\d{{1,2}}|(?:\d{{4}}年)?\d{{1,2}}月\d{{1,2}}[日号]"
    rf"|今天|明天|后天|大后天|(?:下下|下|本|这)?(?:周|星期)[{WEEKDAY}]"
)
CLOCK = re.compile(
    rf"(?P<period>凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?<!\d)(?P<h>{NUM})"
    rf"(?::(?P<m>\d{{2}})(?!\d)|[点时](?P<part>半|一刻|三刻|{NUM}分?)?)"
)
DURATION = re.compile(
    rf"(?:(?P<h>{NUM})个?半?小时|半小时)(?:(?P<m>{NUM})分钟)?|(?P<minutes>{NUM})分钟"
)
REMINDER = re.compile(r"提前(.{1,12}?)提醒(?:我)?")
CHANGE = re.compile(
    r"(?:时间|地点|名称|标题|提醒)?(?:更改为|改到|改成|改为|移到|挪到|调到|推迟到|改名为)"
)
SCOPES = {
    "future": r"(?:本次|这次)(?:及|和|以及)(?:以后|未来|后续|之后)|从这次起|今后|以后所有",
    "all": r"全部|整个系列|所有",
    "single": r"这一次|这次|本次|仅这天",
}
UNSUPPORTED = re.compile(
    "每月|每年|每隔|隔周|每两周|每个工作日|每周末|月底|下个月|或|大概|左右|待定|不确定"
)


class Clarify(Exception):
    """A user-facing question, never an executable partial intent."""


def timezone_for(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError, OSError):
        raise ServiceError(422, 14003, "时区无效") from None


def _number(token: str) -> int:
    if token in {"零", "0", "00"}:
        return 0
    value = minutes_in(token.removeprefix("零") + "分钟")
    if value is None:
        raise Clarify("请确认具体的钟点或时长。")
    return value


def _weekday(word: str) -> int:
    return 7 if word == "天" else WEEKDAY.index(word) + 1


def _date(text: str, today: date) -> tuple[date | None, str]:
    matches = DAY.findall(text)
    if not matches:
        return None, text
    if len(matches) != 1:
        raise Clarify("这次要安排在哪一天？请给出一个明确日期。")
    word = matches[0]
    rest = DAY.sub("", text)
    offsets = {"今天": 0, "明天": 1, "后天": 2, "大后天": 3}
    if word in offsets:
        return today + timedelta(days=offsets[word]), rest
    if "周" in word or "星期" in word:
        offset = _weekday(word[-1]) - today.isoweekday()
        if word.startswith("下"):
            offset += 7 * word.count("下")
        elif not word.startswith(("本", "这")) and offset < 0:
            offset += 7
        return today + timedelta(days=offset), rest
    values = [int(n) for n in re.findall(r"\d+", word)]
    if len(values) == 2:
        values.insert(0, today.year)
    return date(*values), rest


def _wall(day: date, clock: time, zone: ZoneInfo) -> datetime:
    naive = datetime.combine(day, clock)
    value = naive.replace(tzinfo=zone, fold=0)
    if value.astimezone(UTC).astimezone(zone).replace(tzinfo=None) != naive:
        raise Clarify("当地时区没有这个时刻，请换一个时间。")
    return value


def _time(m: re.Match, inherited: str = "") -> time:
    h = _number(m["h"])
    part = m["part"] or m["m"] or "0"
    minute = {"半": 30, "一刻": 15, "三刻": 45}.get(part)
    if minute is None:
        minute = _number(part.removesuffix("分"))
    period = m["period"] or inherited
    if not period and not m["m"] and 1 <= h <= 7:
        raise Clarify("请确认是上午还是下午，也可以用24小时制。")
    if period in {"下午", "晚上", "傍晚"} and 1 <= h < 12:
        h += 12
    elif period == "中午" and 1 <= h <= 2:
        h += 12
    elif period == "凌晨" and h == 12:
        h = 0
    elif period in {"上午", "早上", "凌晨"} and h > 12:
        raise Clarify("时间和上下午不一致，请确认。")
    return time(h, minute)


def _minutes(value: str) -> int:
    match = DURATION.fullmatch(value)
    if not match:
        raise Clarify("请确认相隔多少分钟。")
    hours = _number(match["h"] or "0")
    extra = 30 if "半" in value else 0
    return hours * 60 + extra + _number(match["m"] or match["minutes"] or "0")


def _repeat(text: str, today: date) -> tuple[dict, str]:
    rule = {}
    weekly = re.search(
        rf"每(?:周|星期)([{WEEKDAY}](?:(?:、|,|和)(?:周|星期)?[{WEEKDAY}])*)"
        rf"(?:(?:到|至|-)(?:周|星期)?([{WEEKDAY}]))?",
        text,
    )
    if weekly:
        days = sorted({_weekday(w) for w in weekly[1] if w in WEEKDAY})
        if weekly[2]:
            last = _weekday(weekly[2])
            if len(days) != 1 or last < days[0]:
                raise Clarify("请逐一列出每周重复的星期。")
            days = list(range(days[0], last + 1))
        rule = dict(frequency="weekly", weekdays=days)
        text = text.replace(weekly[0], "", 1)
    elif "每天" in text or "每日" in text:
        rule = dict(frequency="daily")
        text = re.sub("每天|每日", "", text, count=1)
    if "每" in text:
        raise Clarify("请明确每天或每周哪几天重复。")
    if rule:
        until = re.search(rf"(?:直到|截至|截止到?|到)({DAY.pattern})(?:为止)?", text)
        if until:
            end, _ = _date(until[1], today)
            rule["until"] = end.isoformat()
            text = text.replace(until[0], "", 1)
        if re.search(rf"直到|截至|截止|为止|{NUM}(?:次|周|天|个月)", text):
            raise Clarify("请用具体日期说明重复截止时间。")
    return rule, text


def _interval(
    text: str, now: datetime, rule: dict, previous: dict | None = None
) -> tuple[datetime, datetime, str]:
    day, rest = _date(text, now.date())
    if not day and previous:
        day = datetime.fromisoformat(previous["start"]).astimezone(now.tzinfo).date()
    if not day and not rule:
        raise Clarify("想安排在哪一天？")
    clocks = list(CLOCK.finditer(rest))
    if not clocks or len(clocks) > 2:
        raise Clarify("请给出一项日程的开始时间和结束时间。")
    first = clocks[0]
    start_at = _time(first)
    if day is None:
        day = now.date() + timedelta(days=int(start_at <= now.time()))
        while rule.get("weekdays") and day.isoweekday() not in rule["weekdays"]:
            day += timedelta(days=1)
    start = _wall(day, start_at, now.tzinfo)
    if rule.get("weekdays") and day.isoweekday() not in rule["weekdays"]:
        raise Clarify("开始日期与重复星期不一致，请确认。")
    if start.timestamp() <= now.timestamp():
        raise Clarify("开始时间已经过去，请确认新的日期和时间。")
    if rule.get("until") and day.isoformat() > rule["until"]:
        raise Clarify("重复截止日期应不早于开始日期，请确认。")
    rest = rest[: first.start()] + rest[clocks[-1].end() :]
    durations = list(DURATION.finditer(rest))
    if len(clocks) == 2:
        gap = clocks[0].string[first.end() : clocks[1].start()].strip()
        if durations or not re.fullmatch(r"(?:到|至|-|~|—)(?:次日|翌日)?", gap):
            raise Clarify("请确认唯一的起止时间。")
        overnight = gap.endswith(("次日", "翌日"))
        end_day = day + timedelta(days=int(overnight))
        period = "凌晨" if overnight else first["period"] or ""
        end = _wall(end_day, _time(clocks[1], period), now.tzinfo)
    else:
        if len(durations) == 1:
            duration = timedelta(minutes=_minutes(durations[0][0]))
            rest = DURATION.sub("", rest)
        elif previous and not durations:
            duration = datetime.fromisoformat(previous["end"]) - datetime.fromisoformat(
                previous["start"]
            )
        else:
            raise Clarify("这项日程预计持续多久，或几点结束？")
        end = (start.astimezone(UTC) + duration).astimezone(now.tzinfo)
    length = end.timestamp() - start.timestamp()
    if not 0 < length <= 7 * 86400:
        raise Clarify("请确认结束时间，跨午夜请标明次日。")
    return start, end, rest


def _create(text: str, now: datetime) -> dict:
    rule, text = _repeat(text, now.date())
    fields = {}
    if rule:
        fields["repeat"] = rule
    if reminder := REMINDER.search(text):
        fields["reminder_minutes"] = _minutes(reminder[1])
        text = text.replace(reminder[0], "", 1)
    fields["mute_care"] = bool(re.search("免打扰|不要打扰|暂停关怀", text))
    text = re.sub(r"(?:期间)?(?:免打扰|不要打扰|暂停关怀)", "", text)
    start, end, title = _interval(text, now, rule)
    title = re.sub(
        r"^(?:请|帮我|给我|我想|我|安排|添加|创建|新建|一个|日程|提醒我|从)+",
        "",
        title.strip(" ,。"),
    )
    title = re.sub(r"^(?:开始|安排|添加|提醒我|帮我)", "", title).strip(" ,。")
    title = re.sub(r"[, ]*(?:持续|时长|共|用时)?[, 。]*$", "", title)
    if place := re.search(r"(?:^|[, ])地点\s*(?:在|是|:)?\s*([^,。]+)$", title):
        fields["location"] = place[1].strip()
        title = title[: place.start()].strip(" ,。")
    elif place := re.search(
        r"在(.{1,32}?)(?=开会|开组会|开班会|上课|上?自习|阅读|学习|复习|排练|参加|跑步|讨论|[, ])",
        title,
    ):
        fields["location"] = place[1]
        title = title.replace(place[0], "", 1).strip(" ,。")
    title = re.sub("^开(?=组会|班会)", "", title)
    if not title or re.search(r"提前|提醒|周[一二三四五六日天]|[点时]半|分钟|小时|[?？]", title):
        raise Clarify("请确认日程名称、时间和提醒设置。")
    return dict(
        title=title, start=start.isoformat(), end=end.isoformat(), timezone=now.tzinfo.key, **fields
    )


def _scope(text: str, repeating: bool) -> str:
    for value, pattern in SCOPES.items():
        if re.search(pattern, text):
            if not repeating and value != "single":
                raise Clarify("这条日程没有重复规则，请确认要操作的日程。")
            return value
    if repeating:
        raise Clarify("这是重复日程。要处理本次、本次及以后，还是全部？")
    return "single"


async def _existing(
    text: str, operation: str, now: datetime, grant: TaskGrant, tools: ToolsClient | None
) -> dict:
    change = CHANGE.search(text)
    target = text[: change.start()] if change else text
    day, selector = _date(target, now.date())
    clock = CLOCK.search(selector)
    if clock:
        selector = selector.replace(clock[0], "", 1)
    for pattern in SCOPES.values():
        selector = re.sub(pattern, "", selector, count=1)
    selector = re.sub(
        r"^(?:请|帮我|给我|只|把|的|取消|删除|移除|删掉|修改|更改|调整| )+", "", selector
    ).strip(' 「」“”"。')
    if not selector or (operation == "delete" and change):
        raise Clarify("请确认原日程的完整名称和操作。")
    if not day or not tools:
        raise Clarify("请确认原日程的日期和名称，并提供查询该日日程的授权。")
    args = dict(start_date=day.isoformat(), end_date=day.isoformat())
    grant.check_range(args)
    if not any(t["name"] == READ for t in await tools.discover()):
        raise Clarify("当前无法查询原日程，请先确认日程。")
    rows = await tools.invoke(READ, uuid4().hex, args)
    matches = []
    for row in rows:
        data = row["details"]
        start = datetime.fromisoformat(data["start"]).astimezone(now.tzinfo)
        if start.date() != day or normalize("NFKC", data["title"]).strip() != selector:
            continue
        if not clock or _time(clock) == start.time():
            matches.append(row)
    if len(matches) != 1:
        raise Clarify("未能唯一确定原日程，请确认完整名称、日期和开始时间。")
    row = matches[0]
    data = row["details"]
    scope = _scope(target, "repeat" in data)
    result = dict(operation=operation, event_id=row["id"], scope=scope)
    if operation == "update":
        if not change or data["timezone"] != now.tzinfo.key:
            raise Clarify("请说明要修改哪一项和新的内容。")
        value = text[change.end() :].strip(" ,。")
        if change[0].startswith("提醒"):
            update = {"reminder_minutes": _minutes(value.removeprefix("提前"))}
        elif change[0].startswith(("地点", "标题", "名称", "改名")) and value:
            field = "location" if change[0].startswith("地点") else "title"
            update = {field: value}
        else:
            start, end, rest = _interval(value, now, {}, data)
            if rest.strip(" ,。"):
                raise Clarify("请一次说明一项需要修改的内容。")
            update = dict(start=start.isoformat(), end=end.isoformat())
        result["draft"] = data | update
        if scope == "single":
            result["draft"].pop("repeat", None)
    return result


async def parse_schedule(
    context: dict, text: str, grant: TaskGrant, tools: ToolsClient | None
) -> dict:
    text = normalize("NFKC", text).strip()
    if not text:
        raise bad_request()
    if len(text) > 2000:
        raise ServiceError(413, 15002, "日程文字过长")
    text = text.replace("明晚", "明天晚上").replace("今晚", "今天晚上").replace("明早", "明天早上")
    operation = "create"
    if re.search("取消|删除|移除|删掉", text):
        operation = "delete"
    elif CHANGE.search(text) or re.search("修改|更改|调整", text):
        operation = "update"
    now = datetime.fromisoformat(context["now"]).astimezone(timezone_for(context["timezone"]))
    try:
        if (
            UNSUPPORTED.search(text)
            or re.search(r"(?:别|不|无需|勿).{0,8}(?:取消|删|移除|改|调整|免打扰|安排|添加)", text)
            or (operation == "delete" and re.search("提醒|免打扰|关怀", text))
        ):
            raise Clarify("请确认一项明确的日程操作、日期和起止时间。")
        if operation == "create":
            return {"operation": "create", "draft": _create(text, now)}
        return await _existing(
            text, operation, now, grant, tools if READ in context["tools"] else None
        )
    except Clarify as exc:
        return {"operation": operation, "clarify": str(exc)}
    except (ValueError, OverflowError):
        return {"operation": operation, "clarify": "日期或时间无效，请确认后再试。"}
