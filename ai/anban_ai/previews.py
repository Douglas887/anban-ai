"""Translate one explicit request into an expiring backend preview, never a write."""

import re
from datetime import datetime, timedelta
from uuid import uuid4

from .errors import ServiceError
from .schedules import parse_schedule
from .security import TaskGrant
from .state import local_now
from .tools import ToolsClient

NAVIGATION = {
    "课表": "view_timetable",
    "日程": "view_timetable",
    "健康记录": "view_health",
    "个人资料": "edit_profile",
    "记忆管理": "view_memory",
    "兴趣探索": "explore",
}


def navigation(question: str):
    match = re.fullmatch(r"(?:请)?(?:帮我)?(?:打开|查看|进入)(?:我的)?(课表|日程|健康记录|个人资料|记忆管理|兴趣探索)[。！!]?", question.strip())
    if not match:
        return None
    page = match[1]
    data = {"actions": [NAVIGATION[page]]}
    return f"可以从这里进入{page}。", [{"block_id": "link_1", "type": "suggested_actions", "data": data}]


CARDS = {
    "preview_activity_schedule": "schedule_card",
    "preview_create_event": "schedule_card",
    "preview_update_event": "schedule_card",
    "preview_delete_event": "schedule_card",
    "preview_profile_update": "profile_card",
    "preview_memory_update": "memory_card",
    "preview_care_settings": "profile_card",
}


async def direct_reply(body: dict, question: str, grant: TaskGrant, tools: ToolsClient | None):
    """Keep routing and scoped lookups deterministic. Do not pass tool data to a model."""
    if link := navigation(question):
        return link
    context = body["context"]
    names = context["tools"]
    if any(name in CARDS for name in names):
        return await prepare_preview(context, question, grant, tools, body.get("activity_reference"))
    if not tools or len(names) != 1:
        return None
    name = names[0]
    text = question.strip()
    nickname = name == "get_user_profile" and re.fullmatch(r"请?问?我的昵称是什么[？?。]?", text)
    query = re.fullmatch(r"(?:请问)?(今天|明天|后天)(?:有什么|有哪些)(课|课程|个人日程|日程)[？?。]?", text)
    if not nickname and not (query and name in {"get_personal_events", "get_timetable"}):
        return None
    failure = ("目前无法读取这项资料，请稍后再试。", [])
    try:
        if not any(item["name"] == name for item in await tools.discover()):
            return failure
        if nickname:
            profile = await tools.invoke(name, uuid4().hex, {})
            label = profile.get("nickname")
            return (f"你的资料昵称是{label}。" if label else "你还没有设置昵称。"), []
        now = local_now(context)
        day = query[1]
        date = (now.date() + timedelta(days=("今天", "明天", "后天").index(day))).isoformat()
        args = {"start_date": date, "end_date": date}
        links = navigation("查看日程")[1]
        if name == "get_timetable":
            if not body.get("semester_id"):
                return "无法确定对应的学期，请先在课表中选择学期。", links
            args["semester_id"] = body["semester_id"]
            result = await tools.invoke(name, uuid4().hex, args)
            if result["semester_id"] != body["semester_id"]:
                return failure
            if result["exceptions"]:
                return f"{day}有课程变动，请在课表中查看调课或停课后的安排。", links
            classes = []
            for row in result["courses"]:
                course = row["course"]
                for slot in course["times"]:
                    start, end = slot["first_slot"], slot["last_slot"]
                    classes.append((start, f"第{start}至{end}节 {course['name']}"))
            items = [line for _, line in sorted(classes)]
            title = "课程"
        else:
            events = await tools.invoke(name, uuid4().hex, args)
            items = []
            for event in events:
                data = event["details"]
                start = datetime.fromisoformat(data["start"]).astimezone(now.tzinfo)
                end = datetime.fromisoformat(data["end"]).astimezone(now.tzinfo)
                if start.date().isoformat() != date or end <= start:
                    return failure
                items.append(f"{start:%H:%M} 至 {end:%H:%M} {data['title']}")
            items.sort()
            title = "个人日程"
        if not items:
            return f"{day}没有查到已登记的{title}。", links
        suffix = "\n其余安排请在日程页查看。" if len(items) > 12 else ""
        return f"{day}的{title}如下\n" + "\n".join(items[:12]) + suffix, links
    except (ServiceError, KeyError, TypeError, ValueError, OverflowError):
        return failure


async def prepare_preview(context: dict, question: str, grant: TaskGrant, tools: ToolsClient | None,
                          reference: dict | None = None):
    names = set(context["tools"])
    operations = names.intersection(CARDS)
    if len(operations) != 1 or names - operations - {"get_personal_events"}:
        return None
    operation = operations.pop()
    text = question.strip().rstrip("？?。！!")
    fallback = ("暂时无法生成预览，未做任何更改。请检查内容后重试。", [])
    if not tools:
        return fallback
    try:
        if operation == "preview_activity_schedule":
            if not reference:
                return "没有找到上一轮唯一可预约的活动，请在对应活动卡上点「预约」。", []
            when = re.fullmatch(r"请?把刚才推荐的活动安排在((?:今天|明天|后天).{1,16})", text)
            if not when:
                return fallback
            parsed = await parse_schedule(
                context, f"帮我安排{when[1]}活动{reference['minutes']}分钟", grant, None
            )
            if parsed.get("operation") != "create" or "draft" not in parsed:
                return "请明确活动开始的日期和时间，例如明天下午三点。", []
            draft = parsed["draft"]
            args = {key: draft[key] for key in ("start", "end", "timezone")}
            args.update(recommendation_id=reference["id"], allow_conflict=False)
        elif CARDS[operation] == "schedule_card":
            parsed = await parse_schedule(context, text, grant, tools, for_preview=True)
            if "clarify" in parsed:
                return parsed["clarify"], []
            if operation != f"preview_{parsed['operation']}_event":
                return fallback
            if parsed["operation"] == "create":
                args = {"event": parsed["draft"], "allow_conflict": False}
            else:
                change = {k: parsed[k] for k in ("scope", "version", "occurrence_date")}
                if "draft" in parsed:
                    change.update(event=parsed["draft"], allow_conflict=False)
                args = {"event_id": parsed["event_id"], "change": change}
        elif operation == "preview_profile_update" and (
            m := re.fullmatch(r"请?把我的昵称改为([\w-]{1,20})[，,]简介改为([^。？！；\n]{1,80})", text)
        ):
            args = {"profile": {"nickname": m[1], "bio": m[2]}}
        elif operation == "preview_profile_update" and (
            m := re.fullmatch(r"请?把我的昵称改为([\w-]{1,20})", text)
        ):
            args = {"profile": {"nickname": m[1]}}
        elif operation == "preview_memory_update" and (
            m := re.fullmatch(r"请?记住(我喜欢[^，。？！；\n]{1,80})", text)
        ):
            args = {"proposal": {"category": "preference", "content": m[1]}}
        elif operation == "preview_care_settings" and (
            m := re.fullmatch(r"请?把免打扰时间改为([0-2]\d:[0-5]\d)(?:到|至)([0-2]\d:[0-5]\d)", text)
        ):
            if int(m[1][:2]) > 23 or int(m[2][:2]) > 23 or m[1] == m[2]:
                return "请填写两个不同的有效时间，例如 23:00 到 07:00。", []
            args = {"quiet_start": m[1], "quiet_end": m[2]}
        elif operation == "preview_care_settings" and (
            m := re.fullmatch(r"请?把每日关怀上限改为([1-3])次", text)
        ):
            args = {"daily_limit": int(m[1])}
        else:
            return fallback
        if not any(t["name"] == operation for t in await tools.discover()):
            return fallback
        result = await tools.invoke(operation, uuid4().hex, args)
        if result["operation"] != operation or not result["preview_id"]:
            return fallback
    except (ServiceError, KeyError, TypeError, ValueError):
        return fallback
    data = {"operation": operation, "preview_id": result["preview_id"], "fields": {}}
    card = {"block_id": "preview_1", "type": CARDS[operation], "data": data}
    if result.get("conflicts"):
        return "这段时间已有安排，请换个时间再试。当前日程未更改。", [card]
    return "请核对下方预览。确认后才会生效。", [card]
