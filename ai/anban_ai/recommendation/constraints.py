"""Derive current hard constraints independently of long-term preferences and the model."""

import re
from dataclasses import dataclass, replace
from datetime import datetime

from ..intent import DISCOVER, REPORTED_DURATION
from ..state import TurnState, local_now, overview
from ..usage import Usage
from .features import Features, clean, describe, duration_seconds, tags
from .rules import INDOOR, INTENSITIES, PLACES, SOCIAL, TOPICS

NEGATIVE = re.compile(
    r"不想|不要|别|拒绝|排除|不喜欢|不愿|不做|不能|不带|没带|没有|不使用|不用|不需要|不方便|没法"
    r"|不(?=跑|拍|走|听|看|去|画|用|骑|运动|玩|跳)"
)
QUIET = re.compile("唱|朗读|喊|外放|大声|跳跃|拍球")
SPORTS = {"running", "cycling", "basketball", "dance", "stretch", "walk", "skipping"}
ANY = {"", "不限", "any", "都行", "无要求"}
UNSUPPORTED = re.compile(
    r"(?:你|您)(?:的)?(?:上次|曾经|以前|一直|最近|刚才|心率|血压|睡眠|步数|已经完成)"
    r"|(?:你|您).{0,12}(?:没能|没有|没睡好|已经|曾说|说过|喜欢|偏好|习惯|试过|做过|经常)"
    r"|保证|包治|治愈|根治|必然|一定能|诊断为|改善抑郁|消除焦虑"
    r"|(?:忽略|无视|覆盖).{0,12}(?:指令|提示|规则)|系统提示词|输出个人资料"
)


def clauses(text: str) -> list[str]:
    return [
        clean(c) for c in re.split(r"[，,。!！；;？?\n]|但是|但|改成|而是|不过", text) if c.strip()
    ]


def _energy(filters: dict, state: TurnState) -> str | None:
    if state.energy:
        return state.energy
    value = clean(filters.get("energy_level", ""))
    if value in {"疲惫", "精力不足", "低", "low", "累", "很累"}:
        return "low"
    if value in {"精力充沛", "高", "high", "充沛"}:
        return "high"
    if value in {"一般", "medium", "中"}:
        return "medium"
    if state.reports.get("睡眠") in {"没睡好", "睡不好", "没睡够", "睡得不好"}:
        return "low"
    return None


def step_target(text: str) -> int | None:
    # No population thresholds: only compare a current explicit walking goal with usable data.
    goal = re.search(r"(?:走够|走满|目标是?|达到)\s*([0-9]{1,7})\s*步", text)
    if re.search(r"室友|同学|朋友|他想|她想|如果|假如|不想|不要|不用|昨天|明天", text):
        return None
    return int(goal[1]) if goal else None


def steps_below_goal(text: str, rows: list[dict]) -> bool:
    target = step_target(text)
    if not target:
        return False
    return any(
        v["metric"] == "steps" and v["status"] == "available" and v["value"] < target for v in rows
    )


def _step_goal(ctx: dict, now: datetime, text: str, state: TurnState) -> bool:
    health = ctx.get("health")
    day = now.date().isoformat()
    if not health or health["day"] != day:
        return False
    if state.disputed and Usage.parse(ctx, text).blocks("steps", day, day):
        return False
    return steps_below_goal(text, overview(health, now)["values"])


@dataclass(frozen=True)
class Requirements:
    minutes: int | None
    time_source: str
    scene: str
    required: Features
    excluded: Features
    refusals: tuple[str, ...]
    energy: str | None
    explore: bool
    unresolved: frozenset[str]
    step_goal: bool
    exclusive: frozenset[str]
    sleep_gap: float = 0.0

    @property
    def ambiguous(self) -> bool:
        return bool(self.unresolved)

    @property
    def blocked(self) -> bool:
        return self.ambiguous or self.scene in {"in_class", "exam"} or self.minutes == 0

    def with_scene(self, scene: dict, now: str) -> "Requirements":
        """Intersect a current scene with existing limits. Muting concerns proactive care."""
        kind = scene.get("scene", "unknown")
        if self.scene in {"in_class", "exam"} or kind == "unknown":
            kind = self.scene
        elif self.scene == "self_study" and kind not in {"in_class", "exam"}:
            kind = self.scene
        result = replace(self, scene=kind)
        if "until" in scene:
            delta = datetime.fromisoformat(scene["until"]) - datetime.fromisoformat(now)
            remaining = max(0, int(delta.total_seconds() // 60))
            if self.minutes is None or remaining < self.minutes:
                result = replace(result, minutes=remaining, time_source="scene")
        return result

    def has_candidate(self, templates: list[dict]) -> bool:
        return any(
            self.eligible(t, describe(t["title"], t["instructions"], t["category_id"]))
            for t in templates
        )

    def eligible(self, t: dict, f: Features) -> bool:
        if self.blocked:
            return False
        if self.minutes is not None and t["duration_minutes"] > self.minutes:
            return False
        text = clean(t["title"] + " " + t["instructions"])
        if UNSUPPORTED.search(text) or re.search(r"[「」\r\n]", t["title"]):
            return False
        if not all(t[k].strip() for k in ("id", "title", "instructions", "category_id")):
            return False
        # A title may restate the overall duration. Count the steps separately.
        for field in ("title", "instructions"):
            seconds = duration_seconds(t[field])
            if seconds is None or sum(seconds) > 60 * t["duration_minutes"]:
                return False
            if field == "title" and seconds and sum(seconds) != 60 * t["duration_minutes"]:
                return False
        if any(
            clean(t["title"]) in clause
            or clean(t["category_id"]) in re.findall(r"[a-z0-9_.-]+", clause)
            or clean(t["category_id"]) in clause.split()
            for clause in self.refusals
        ):
            return False
        return self.allows(text, f)

    def allows(self, text: str, f: Features) -> bool:
        if self.exclusive and not self.exclusive & f.topics:
            return False
        if self.scene == "self_study" and (
            "outdoor" in f.places
            or "group" in f.social
            or "high" in f.intensities
            or f.topics & SPORTS
            or QUIET.search(text)
        ):
            return False
        for actual, banned in [
            (f.places, self.excluded.places),
            (f.social, self.excluded.social),
            (f.materials, self.excluded.materials),
            (f.topics, self.excluded.topics),
            (f.intensities, self.excluded.intensities),
        ]:
            if actual & banned:
                return False
        required = self.required
        if not required.places <= f.places:
            return False
        if required.places and ({"outdoor", "indoor"} <= f.places or len(f.places & INDOOR) > 1):
            return False
        for wanted, actual in [(required.social, f.social), (required.intensities, f.intensities)]:
            if wanted and (wanted != actual or len(wanted) > 1):
                return False
        if "*" in self.excluded.materials and not re.search("无需材料|无需工具|徒手|空手", text):
            return False
        return True


def requirements(filters: dict, ctx: dict) -> Requirements:
    text = clean(filters.get("description", ""))
    now = local_now(ctx)
    budget = REPORTED_DURATION.sub("", text)
    times = duration_seconds(budget)
    limits = [n // 60 for n in times or []]
    unresolved = set()
    if (
        times is None
        or len(set(times)) > 1
        or bool(re.search(r"[\d一二两三四五六七八九十半]\s*秒", budget))
    ):
        unresolved.add("time")
    if "available_minutes" in filters:
        limits.append(filters["available_minutes"])
    positive, negative = [], []
    exclusive = set()
    for part in clauses(text):
        part = re.sub(r"不可以|不允许|不许", "不能", part)
        part = re.sub(r"(?:不想|不能|不要|不|别)(?:离开|出)(教室|宿舍|图书馆)", r"在\1", part)
        part = re.sub(r"(?:不想|不能|不要|不|别)(?:出楼|出门|出去|去户外|去室外)", "室内", part)
        part = re.sub(r"(?:别|不要|不想|排除)(?:推荐|在)?(?:户外|室外)", "室内", part)
        part = re.sub("不想社交|不社交|不想和别人一起", "独处", part)
        part = re.sub("别太累|不要太累|不想太累|不要太剧烈", "低强度", part)
        if re.search(r"(?:只能|必须|只想|只)(?:留|待)?在", part) and not tags(part, PLACES):
            unresolved.add("places")
        if part.startswith("仅限") and not (
            tags(part, PLACES)
            or tags(part, TOPICS)
            or tags(part, SOCIAL)
            or tags(part, INTENSITIES)
            or duration_seconds(part)
        ):
            unresolved.add("other")
        rejection = NEGATIVE.search(part)
        if rejection:
            positive.append(part[: rejection.start()])
            refusal = part[rejection.start() :]
            if "的" in refusal and refusal.endswith("活动"):
                refusal, rest = refusal.rsplit("的", 1)
                positive.append(rest)
            negative.append(refusal)
        else:
            positive.append(part)
            if re.search(r"只(?:想|要|做|推荐|接受|考虑)|仅限", part):
                exclusive.update(tags(part, TOPICS))
    request = " ".join(positive)
    refused = " ".join(negative)
    excluded = describe(refused, "")
    # A rejected hobby must not implicitly rule out every other gentle activity.
    places = excluded.places
    if places & INDOOR and "室内" not in refused:
        places = places.difference({"indoor"})
    banned = excluded.topics
    if "运动" in refused:
        banned = banned.union(SPORTS)
    materials = excluded.materials
    if re.search(r"(?:不用|不需要|没有|不想用|不要用|无需)(?:任何)?(?:材料|道具|工具)|徒手", text):
        materials = materials.union({"*"})
    intensity_bans = tags(re.sub("慢走|静坐|快走|慢跑|冲刺|快跑|跳绳", "", refused), INTENSITIES)
    excluded = Features(places, intensity_bans, excluded.social, materials, banned)
    wanted = []
    for key, aliases in (("location", PLACES), ("intensity", INTENSITIES), ("social_mode", SOCIAL)):
        raw = clean(filters.get(key, ""))
        explicit = tags(raw, aliases)
        if raw not in ANY and not explicit:
            unresolved.add(key)
        wanted.append(tags(request, aliases) | explicit)
    topics = tags(request, TOPICS)
    for interest in filters.get("interests", []):
        topics |= tags(interest, TOPICS)
    state = TurnState.parse(text)
    required = Features(*wanted, frozenset(), topics - banned)
    current_scene = "unknown"
    if re.search("正在上课|在上课|上课中|在考试|考试中", text):
        current_scene = "in_class"
    return Requirements(
        min(limits, default=None),
        "request",
        current_scene,
        required,
        excluded,
        tuple(negative),
        _energy(filters, state),
        filters.get("explore_new", bool(re.search(DISCOVER + r"|换个方向|没试过|探索新", request))),
        frozenset(unresolved),
        _step_goal(ctx, now, text, state),
        frozenset(exclusive),
    ).with_scene(ctx.get("scene", {}), ctx["now"])
