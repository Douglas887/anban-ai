"""Request-local restrictions. These can narrow a verified grant, never expand it."""

import re
from dataclasses import dataclass, field
from datetime import date, timedelta

from .state import REJECT, UNITS, local_now, replacements

METRICS = {
    "sleep_duration": "睡眠|睡觉|昨晚|昨夜",
    "steps": "步数|计步",
    "heart_rate": "心率|心跳",
    "activity_duration": "活动时长|运动时长",
}
DEVICE = re.compile("手环|手表|穿戴|设备|健康数据|健康记录|读数")
ERROR = re.compile(
    r"不太?准|不对|不可信|不可靠|有问题|有误|错误|记错|测错|算错|没有?[戴带]|忘了戴|摘了|坏了|不是我的"
)
REFUSAL = (
    r"(?:不要|不用|不想|不许|禁止|无需|不需要|不再|不必|别|勿|忽略|停用|排除|关闭|"
    r"不(?=用|按|看|查|读|参考|根据|结合|使用|采纳|考虑))"
)
USE = r"(?:参考|参照|依据|根据|结合|基于|按|使用|用|读取|查看|查|看|访问|调用|考虑|利用|套用|带入)"
PREFIX = (
    rf"{REFUSAL}(?:再)?{USE}?"
    r"(?:我|任何|所有|之前|过去|以前|以往|已有|已存|保存|上次|历史|个人|的|长期|旧){0,8}"
)
HEALTH_REFUSAL = re.compile(
    rf"{PREFIX}(?:今天|昨天|昨晚|今日|昨日)?的?(?:手环|手表|设备|穿戴|健康|读数|睡眠|心率|步数|运动时长|活动时长)"
    r"(?:的?(?:数据|记录|读数|时长))?"
)
RESTORE = re.compile(
    r"^(?:我|现在|可以|请|同意|允许|已经|确认|了)*"
    r"(?:(?:恢复|重新|继续|再次)(?:参考|使用|用|采信|读取|考虑|按)|"
    r"(?:确认|核实).{0,12}(?:是准确的|准确无误|没有问题|没问题|可信))"
)
CURRENT_ONLY = re.compile(
    r"只(?:按|用|使用|根据|看|参考|考虑)(?:我)?(?:这次|本轮|当前|现在|这条)"
    r"(?:说|输入|描述|消息|信息|的)"
)
SESSION = re.compile(
    "以后|接下来|今后|从现在起|本次对话|本次会话|这段对话|这个会话|一直|都不要|不再|关闭个性化"
)
PARTS = re.compile(r"[,，。！!；;\n]|(?<=[?？])|但是|不过|但")
MARKER = "本会话停用范围："
SOURCE_NAMES = {
    "偏好": "profile",
    "喜好": "profile",
    "兴趣": "profile",
    "兴趣偏好": "profile",
    "兴趣爱好": "profile",
    "历史偏好": "profile",
    "画像": "profile",
    "个人资料": "profile",
    "个性化": "profile",
    "反馈": "feedback",
    "上次体验": "feedback",
    "上次的体验": "feedback",
    "历史体验": "feedback",
    "评价": "feedback",
    "记忆": "memory",
    "历史": "history",
    "聊天记录": "history",
    "对话记录": "history",
    "历史记录": "history",
    "个人信息": "all",
}
SOURCE = "(?:" + "|".join(sorted(SOURCE_NAMES, key=len, reverse=True)) + ")"
PERSONAL = re.compile(rf"{PREFIX}(?P<sources>{SOURCE}(?:(?:和|以及|、|及|与){SOURCE})*)")


def request_text(text: str) -> str:
    """Separate source restrictions from activity refusals and generic no-tool requests."""
    return HEALTH_REFUSAL.sub("", PERSONAL.sub("", CURRENT_ONLY.sub("", text))).strip()


def _metrics(text: str) -> set[str]:
    # Explicit metrics win over an incidental reference to last night.
    found = {metric for metric, pattern in METRICS.items() if re.search(pattern, text)}
    if len(found) > 1 and not re.search("睡眠|睡觉", text):
        found.discard("sleep_duration")
    return found


def _day(text: str, today: date) -> str:
    if match := re.search(r"\d{4}-\d{2}-\d{2}", text):
        return match[0]
    if "昨天" in text or "昨日" in text:
        return (today - timedelta(days=1)).isoformat()
    if re.search("今天|今日|昨晚|昨夜|今早", text):
        return today.isoformat()
    return "*"


@dataclass
class Usage:
    sources: set[str] = field(default_factory=set)
    records: set[tuple[str, str]] = field(default_factory=set)

    @property
    def restricted(self) -> bool:
        return bool(self.sources or self.records)

    @property
    def profile(self) -> bool:
        return bool(self.sources & {"profile", "all"})

    @property
    def feedback(self) -> bool:
        return self.profile or bool(self.sources & {"feedback", "history"})

    def apply(self, text: str, today: date, *, current: bool, allow_restore: bool = True) -> None:
        """Replay user statements in order. Ordinary opt-outs expire after one turn."""
        if corrected_metrics := replacements(text):
            day = _day(text, today)
            self.records.update(
                (metric, today.isoformat() if day == "*" else day) for metric in corrected_metrics
            )
        for clause in PARTS.split(text):
            clause = re.sub(r"\s+", "", clause)
            if not clause or re.search(r"^(?:如果|假如|比如|朋友说|同学说|室友说)", clause):
                continue
            persistent = SESSION.search(clause)
            restore = RESTORE.match(clause) and not re.search(
                "不要|暂不|别|不允许|不想|[吗么?？]", clause
            )
            if restore and allow_restore:
                for name, key in SOURCE_NAMES.items():
                    if name in clause:
                        self.sources.discard(key)
                metrics = _metrics(clause)
                if not metrics and DEVICE.search(clause):
                    metrics = set(UNITS)
                day = _day(clause, today)
                self.records = {
                    (m, d) for m, d in self.records if m not in metrics or (day != "*" and d != day)
                }
                continue
            if current or persistent:
                for match in PERSONAL.finditer(clause):
                    self.sources.update(
                        SOURCE_NAMES[k] for k in re.findall(SOURCE, match["sources"])
                    )
                if CURRENT_ONLY.search(clause):
                    self.sources.add("all")
            clause = PERSONAL.sub("", clause)
            metrics = _metrics(clause)
            corrected = ERROR.search(clause) and (
                metrics or DEVICE.search(clause) or REJECT.search(clause)
            )
            if not (corrected or REJECT.search(clause) or HEALTH_REFUSAL.search(clause)):
                continue
            if not current and not persistent and not corrected:
                continue
            if (
                not metrics
                and re.search("反馈|偏好|记忆|兴趣", clause)
                and not DEVICE.search(clause)
            ):
                continue
            day = _day(clause, today)
            if day == "*" and corrected and not persistent:
                day = today.isoformat()
            self.records.update((metric, day) for metric in metrics or UNITS)

    @classmethod
    def parse(
        cls, context: dict, text: str, history: list[dict] | None = None, summary: str = ""
    ) -> "Usage":
        usage = cls()
        today = local_now(context).date()
        # A summary can only carry restrictions. It cannot grant or restore access.
        for line in summary.splitlines():
            if line.startswith(MARKER):
                for token in line.removeprefix(MARKER).split():
                    metric, sep, day = token.partition("@")
                    if metric in UNITS and sep and re.fullmatch(r"\*|\d{4}-\d{2}-\d{2}", day):
                        usage.records.add((metric, day))
                    elif token in SOURCE_NAMES.values():
                        usage.sources.add(token)
            else:
                usage.apply(line, today, current=False, allow_restore=False)
        for turn in history or []:
            if turn["role"] == "user":
                usage.apply(turn["text"], today, current=False)
        usage.apply(text, today, current=True)
        return usage

    def summary(self) -> str:
        tokens = self.sources | {f"{m}@{d}" for m, d in self.records}
        return MARKER + " ".join(sorted(tokens))

    def blocks(self, metric: str, first: str, last: str) -> bool:
        return "all" in self.sources or any(
            m == metric and (d == "*" or first <= d <= last) for m, d in self.records
        )

    def permits_query(self, name: str, args: dict | None, *, compare: bool = False) -> bool:
        if not args:
            return True
        if name == "get_health_overview":
            return not any(self.blocks(m, args["date"], args["date"]) for m in UNITS)
        if name == "get_health_trends" and not compare:
            return not self.blocks(args["metric"], args["start_date"], args["end_date"])
        if name == "get_health_baselines" or (name == "get_health_trends" and compare):
            # T04 comparisons and T05 both use aggregates that can contain a
            # disputed record, even when the requested day's reading is valid.
            end = args.get("date") or args["end_date"]
            day = date.fromisoformat(end)
            start = date.fromordinal(max(1, day.toordinal() - 30))
            return not self.blocks(args["metric"], start.isoformat(), end)
        return True

    def context(self, context: dict) -> dict:
        if not self.restricted:
            return context
        ctx = context.copy()
        tools = set(ctx.get("tools", []))
        if self.profile:
            ctx.pop("preferences", None)
            tools.difference_update({"get_user_profile", "get_user_preferences"})
        if self.profile or "memory" in self.sources:
            ctx.pop("memories", None)
            tools.discard("get_user_memories")
        if "history" in self.sources and "memories" in ctx:
            ctx["memories"] = [m for m in ctx["memories"] if m["source"] != "chat"]
        if self.feedback:
            tools.difference_update(
                {"get_feedback_history", "get_activity_history", "get_growth_overview"}
            )
            if "memories" in ctx:
                ctx["memories"] = [m for m in ctx["memories"] if m["source"] != "feedback"]
        if "all" in self.sources:
            tools.intersection_update({"get_activity_templates"})
        if "tools" in ctx:
            ctx["tools"] = [name for name in ctx["tools"] if name in tools]
        if health := ctx.get("health"):
            values = [
                v
                for v in health["values"]
                if not self.blocks(v["metric"], health["day"], health["day"])
            ]
            if values:
                ctx["health"] = health | {"values": values}
            else:
                ctx.pop("health")
        return ctx
