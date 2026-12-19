"""Derive current hard constraints independently of long-term preferences and the model."""

import re
from dataclasses import dataclass
from datetime import datetime

from ..state import TurnState, overview
from .features import Features, clean, describe, duration_seconds, tags
from .rules import INDOOR, INTENSITIES, PLACES, SOCIAL, TOPICS

NEGATIVE = re.compile(
    r"不想|不要|别|拒绝|排除|不喜欢|不愿|不做|不能|不带|没带|没有|不使用|不用|不需要|不方便|没法"
    r"|不(?=跑|拍|走|听|看|去|画|用|骑|运动|玩|跳)"
)
QUIET = re.compile("唱|朗读|喊|外放|大声|跳跃|拍球")
SPORTS = {"running", "cycling", "basketball", "dance", "stretch", "walk", "skipping"}
ANY = {"", "不限", "any", "都行", "无要求"}


def clauses(text: str) -> list[str]:
    return [
        clean(c) for c in re.split(r"[，,。!！；;？?\n]|但是|但|改成|而是|不过", text) if c.strip()
    ]


def _energy(filters: dict, state: TurnState) -> str | None:
    cue = state.reports.get("精力")
    if cue:
        return "high" if cue in {"不累", "不困", "很有精神", "精力充沛", "精神不错"} else "low"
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


def _step_goal(ctx: dict, now: datetime, text: str, state: TurnState) -> bool:
    # No population thresholds: only compare a current explicit walking goal with usable data.
    goal = re.search(r"(?:走够|走满|目标是?|达到)\s*([0-9]{1,7})\s*步", text)
    health = ctx.get("health")
    if not goal or state.disputed or not health or health["day"] != now.date().isoformat():
        return False
    return any(
        v["metric"] == "steps" and v["status"] == "available" and v["value"] < int(goal[1])
        for v in overview(health, now)["values"]
    )


@dataclass(frozen=True)
class Requirements:
    minutes: int | None
    scene: str
    required: Features
    excluded: Features
    refusals: tuple[str, ...]
    energy: str | None
    explore: bool
    ambiguous: bool
    step_goal: bool
    exclusive: frozenset[str]

    def has_candidate(self, templates: list[dict]) -> bool:
        return any(
            self.eligible(t, describe(t["title"], t["instructions"], t["category_id"]))
            for t in templates
        )

    def eligible(self, t: dict, f: Features) -> bool:
        if self.ambiguous or self.scene in {"in_class", "exam"}:
            return False
        if self.minutes is not None and t["duration_minutes"] > self.minutes:
            return False
        text = clean(t["title"] + " " + t["instructions"])
        if not all(t[k].strip() for k in ("id", "title", "instructions", "category_id")):
            return False
        if self.exclusive and not self.exclusive & f.topics:
            return False
        # A title may restate the overall duration. Count the steps separately.
        for field in ("title", "instructions"):
            seconds = duration_seconds(t[field])
            if seconds is None or sum(seconds) > 60 * t["duration_minutes"]:
                return False
        if self.scene == "self_study" and (
            "outdoor" in f.places
            or "group" in f.social
            or "high" in f.intensities
            or f.topics & SPORTS
            or QUIET.search(text)
        ):
            return False
        if any(
            clean(t["title"]) in clause
            or clean(t["category_id"]) in re.findall(r"[a-z0-9_.-]+", clause)
            or clean(t["category_id"]) in clause.split()
            for clause in self.refusals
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
    now = datetime.fromisoformat(ctx["now"])
    scene = ctx.get("scene", {})
    times = duration_seconds(text)
    limits = [n // 60 for n in times or []]
    ambiguous = (
        times is None
        or len(set(times)) > 1
        or bool(re.search(r"[\d一二两三四五六七八九十半]\s*秒", text))
    )
    if "available_minutes" in filters:
        limits.append(filters["available_minutes"])
    if "until" in scene:
        remaining = int((datetime.fromisoformat(scene["until"]) - now).total_seconds() // 60)
        if remaining >= 0:
            limits.append(remaining)
        else:
            scene = {}
    positive, negative = [], []
    exclusive = set()
    for part in clauses(text):
        part = re.sub(r"(?:不想|不能|不要|不|别)(?:离开|出)(教室|宿舍|图书馆)", r"在\1", part)
        part = re.sub(r"(?:不想|不能|不要|不|别)(?:出楼|出门|出去|去户外|去室外)", "室内", part)
        part = re.sub("不想社交|不社交|不想和别人一起", "独处", part)
        part = re.sub("别太累|不要太累|不想太累|不要太剧烈", "低强度", part)
        if re.search(r"(?:只能|必须|只想|只)(?:留|待)?在", part) and not tags(part, PLACES):
            ambiguous = True
        if part.startswith("仅限") and not (
            tags(part, PLACES)
            or tags(part, TOPICS)
            or tags(part, SOCIAL)
            or tags(part, INTENSITIES)
            or duration_seconds(part)
        ):
            ambiguous = True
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
            ambiguous = True
        wanted.append(tags(request, aliases) | explicit)
    topics = tags(request, TOPICS)
    for interest in filters.get("interests", []):
        topics |= tags(interest, TOPICS)
    state = TurnState.parse(text)
    required = Features(*wanted, frozenset(), topics - banned)
    current_scene = scene.get("scene", "unknown")
    if re.search("正在上课|在上课|上课中|在考试|考试中", text):
        current_scene = "in_class"
    return Requirements(
        min(limits, default=None),
        current_scene,
        required,
        excluded,
        tuple(negative),
        _energy(filters, state),
        filters.get(
            "explore_new", bool(re.search("新兴趣|新爱好|换个方向|没试过|探索新", request))
        ),
        ambiguous,
        _step_goal(ctx, now, text, state),
        frozenset(exclusive),
    )
