import pytest

from anban_ai.recommendation.features import describe, durations
from anban_ai.recommendation.ranking import rank

NOW = "2026-12-16T09:40:00+08:00"
CTX = {"now": NOW, "tools": [], "task_id": "test", "timezone": "Asia/Shanghai"}


def item(key, category, title, minutes, steps):
    return dict(
        id=key, category_id=category, title=title, duration_minutes=minutes, instructions=steps
    )


PHOTO = item("T1", "photo", "寻找三种光影", 3, "独自在教室窗边用手机拍摄课桌上的光影。")
WALK = item("T2", "walk", "走一小圈", 5, "独自在室外沿操场慢走一圈。")
SKETCH = item("T3", "sketch", "速写", 4, "自己在教室用纸笔画下窗外的景物。")
SONG = item("T4", "music", "一起听音乐", 5, "在宿舍邀请室友一起用耳机听一首歌。")
RUN = item("T5", "running", "跑步", 10, "到操场进行高强度跑步。")
UNKNOWN = item("T6", "unknown", "暂停", 2, "稍作调整。")
POOL = [PHOTO, WALK, SKETCH, SONG, RUN, UNKNOWN]
MEMORY = {
    "id": "mid",
    "category": "interest",
    "source": "manual",
    "version": 1,
    "status": "active",
    "confirmed_at": "2026-12-14T08:00:00+08:00",
    "content": "课间优先留在室内",
}


def titles(filters, pool=POOL, **ctx):
    return [row.activity["title"] for row in rank(pool, filters, CTX | ctx, limit=10)]


def test_features_and_minutes():
    f = describe(PHOTO["title"], PHOTO["instructions"], "photo")
    assert {"indoor", "classroom"} <= f.places and "low" in f.intensities
    assert f.social == {"solo"} and "手机" in f.materials
    assert durations("先用两分钟，再用３分钟") == [2, 3]
    assert durations("半小时") == [30]


@pytest.mark.parametrize(
    "filters,allowed",
    [
        ({"available_minutes": 3}, [PHOTO, UNKNOWN]),
        ({"available_minutes": 12, "description": "我只有三分钟"}, [PHOTO, UNKNOWN]),
        ({"location": "classroom"}, [PHOTO, SKETCH]),
        ({"location": "indoor"}, [PHOTO, SKETCH, SONG]),
        ({"location": "outdoor"}, [WALK, RUN]),
        ({"location": "不存在的位置"}, []),
        ({"social_mode": "solo"}, [PHOTO, WALK, SKETCH]),
        ({"social_mode": "group"}, [SONG]),
        ({"intensity": "low"}, [PHOTO, WALK, SKETCH, SONG]),
        ({"description": "在教室，一个人，轻松一点，没有手机"}, [SKETCH]),
        ({"description": "只想留在室内，不想摄影，也没有耳机"}, [SKETCH]),
        ({"description": "我不想跑步，也不要散步"}, [PHOTO, SKETCH, SONG, UNKNOWN]),
        ({"description": "今天不想摄影，只有五分钟"}, [WALK, SKETCH, SONG, UNKNOWN]),
        ({"description": "我只有两分钟或者五分钟，想留在教室"}, []),
        ({"description": "只能在室内", "location": "outdoor"}, []),
        ({"location": "indoor", "description": "不要用纸笔，没有耳机"}, [PHOTO]),
    ],
)
def test_hard_constraints(filters, allowed):
    assert set(titles(filters)) == {t["title"] for t in allowed}


def test_scene_deadline_floor_and_class():
    scene = {"scene": "class_break", "muted": False, "until": "2026-12-16T09:43:59+08:00"}
    assert set(titles({"available_minutes": 10}, scene=scene)) == {PHOTO["title"], UNKNOWN["title"]}
    assert not titles({}, scene={**scene, "until": "2026-12-16T09:40:40+08:00"})
    assert not titles({}, scene={"scene": "exam", "muted": True})
    assert not titles({}, [WALK, RUN, SONG], scene={"scene": "self_study", "muted": False})


def test_deterministic_ties_no_assumed_interests():
    pool = [item(k, k, "活动" + k, 5, "原地停留") for k in "cab"]
    result = rank(pool, {}, CTX)
    assert [r.activity["title"] for r in result] == ["活动a", "活动b", "活动c"]
    assert result == rank(pool[::-1], {}, CTX)
    assert all(r.activity["direction"] == "discovery" and not r.parts for r in result)


def test_scoring_and_data_minimization():
    filters = {"available_minutes": 5, "interests": ["摄影"], "energy_level": "low"}
    result = rank(POOL, filters, CTX | {"preferences": ["photography"]}, limit=10)
    first = result[0]
    assert first.activity["title"] == PHOTO["title"] and first.activity["direction"] == "familiar"
    assert first.parts == {"need": 1, "interest": 1, "energy": 1, "time": 0.8, "novelty": 1}
    assert first.score == pytest.approx(100 * (25 + 20 + 15 + 8 + 10) / 80)
    assert first.reasons and "T1" not in str(first.activity)
    assert any(r.activity["direction"] == "related" for r in result)


def test_feedback_requires_usable_object_and_sentiment():
    f = {"entry": {"text": "我喜欢摄影", "allow_personalization": True}, "outcome": "completed"}
    pool = [PHOTO, WALK]
    assert rank(pool, {}, CTX, feedback=[f])[0].activity["title"] == PHOTO["title"]
    for change in [
        {"allow_personalization": False},
        {"text": "很好", "rating": 4},
        {"text": "", "rating": 4, "tag_ids": ["photo"]},
    ]:
        result = rank(pool, {}, CTX, feedback=[{**f, "entry": f["entry"] | change}])
        assert result == rank(pool, {}, CTX)
    negative = {**f, "entry": {**f["entry"], "text": "不喜欢摄影"}}
    assert rank(pool, {}, CTX, feedback=[negative])[0].activity["title"] == WALK["title"]
    assert rank(
        pool,
        {},
        CTX,
        feedback=[
            {**f, "outcome": "skipped", "entry": {"rating": 1, "allow_personalization": True}}
        ],
    ) == rank(pool, {}, CTX)


def test_memory_revocation_and_precedence():
    scene = {"scene": "class_break", "muted": False}
    filters = {"available_minutes": 5}
    pool = [WALK, PHOTO]
    original = titles(filters, pool, scene=scene)
    assert original[0] == WALK["title"]
    assert titles(filters, pool, scene=scene, memories=[MEMORY])[0] == PHOTO["title"]
    for changes in [
        {"status": "review"},
        {"status": "expired"},
        {"confirmed_at": "2027-01-01T00:00:00Z"},
        {"valid_until": "2026-12-15T00:00:00Z"},
    ]:
        assert titles(filters, pool, scene=scene, memories=[MEMORY | changes]) == original
    assert titles({"description": "不要摄影"}, pool, scene=scene, memories=[MEMORY]) == [
        WALK["title"]
    ]


def test_diversity_exploration_and_repeat_penalty():
    copies = [{**PHOTO, "id": str(k), "title": f"光影练习{k}"} for k in range(4)]
    ctx = CTX | {"preferences": ["摄影"]}
    pool = [*copies, SONG, PHOTO, {**PHOTO, "id": "copy"}]
    assert len(rank(pool, {}, ctx, limit=10)) == 6
    assert rank(pool, {}, ctx) == rank(pool[::-1], {}, ctx)
    assert any(
        r.activity["direction"] == "discovery" for r in rank(pool, {"explore_new": True}, ctx)
    )
    history = [{"role": "assistant", "text": "上一轮推荐了光影练习0。"}]
    assert rank(copies, {}, ctx, history=history)[0].activity["title"] != "光影练习0"


def test_user_state_overrides_weak_signals():
    assert titles({"description": "我今天有点累"}, [RUN, PHOTO])[0] == PHOTO["title"]
    assert rank([PHOTO], {}, CTX)[0].parts == {}
    assert titles({"location": "outdoor", "description": "不想跑步"}, [RUN, PHOTO]) == []


@pytest.mark.parametrize("text", ["不能离开教室", "我不想出教室", "只在教室里", "想待在教室里"])
def test_staying_in_classroom_is_a_positive_constraint(text):
    assert set(titles({"description": text})) == {PHOTO["title"], SKETCH["title"]}


@pytest.mark.parametrize("text", ["最多1.5分钟", "我只有90秒", "只有半分钟", "只能在地铁上完成"])
def test_unsupported_or_short_time_and_place(text):
    assert not titles({"description": text})


def test_refusals_and_weak_feedback():
    assert not titles({"description": "不跑步"}, [RUN])
    assert not titles({"description": "不要用任何道具"}, [SONG, SKETCH])
    assert not titles({"description": "没有手机或相机"}, [PHOTO])
    assert not titles({"description": "别拍照了"}, [PHOTO])
    assert not titles({"description": "排除running"}, [RUN])
    vague = {"entry": {"text": "我很喜欢", "allow_personalization": True}}
    assert rank(POOL, {}, CTX, feedback=[vague]) == rank(POOL, {}, CTX)


def test_goal_uses_only_current_trusted_step_value():
    steps = {
        "metric": "steps",
        "value": 300,
        "source": "band",
        "unit": "steps",
        "status": "available",
    }
    health = {"day": "2026-12-16", "values": [steps]}
    filters = {"description": "今天想走够5000步"}
    pool = [PHOTO, WALK]
    assert titles(filters, pool, health=health)[0] == WALK["title"]
    assert titles(
        filters, pool, health=health | {"values": [steps | {"status": "outdated"}]}
    ) == titles(filters, pool)
    assert titles({"description": "手环没戴好，今天想走够5000步"}, pool, health=health) == titles(
        filters, pool
    )


def test_duplicate_id_and_unverified_associations():
    assert not titles({}, [PHOTO | {"id": " "}])
    general = rank(POOL, {}, CTX)
    assert rank(POOL, {}, CTX, history=[{"role": "assistant", "text": "你好"}]) == general
    for text in ["很喜欢这个", "虽然不喜欢摄影但喜欢跑步和音乐"]:
        feedback = [{"entry": {"text": text, "allow_personalization": True}}]
        assert rank([SONG, RUN], {}, CTX, feedback=feedback) == rank([SONG, RUN], {}, CTX)


@pytest.mark.parametrize(
    "statement", ["我室友喜欢摄影", "你喜欢摄影吗？", "如果我喜欢摄影", "我并不太喜欢摄影"]
)
def test_no_invented_positive_feedback(statement):
    feedback = [{"entry": {"text": statement, "allow_personalization": True}}]
    result = rank([PHOTO, WALK], {}, CTX, feedback=feedback)
    assert next(r for r in result if r.template_id == "T1").parts.get("feedback", 0) <= 0.5


@pytest.mark.parametrize(
    "text", ["只能在食堂", "我在考试", "只有30秒", "不要用任何材料", "我正在上课"]
)
def test_additional_restrictive_phrases(text):
    assert not titles({"description": text})


def test_cannot_go_out():
    assert set(titles({"description": "不能出门"})) == {
        PHOTO["title"],
        SKETCH["title"],
        SONG["title"],
    }
    assert not titles({"description": "别跑步"}, [RUN])


@pytest.mark.parametrize("text", ["只有两三分钟", "只有三到五分钟", "两至五分钟", "有3～5分钟"])
def test_range_needs_clarification(text):
    assert not titles({"description": text})


@pytest.mark.parametrize(
    "steps", ["先用三分钟观察光线，再用三分钟拍摄。", "在教室拍照300秒", "拍照两分钟，再观察90秒"]
)
def test_template_steps_exceed_declared_budget(steps):
    assert not titles({"available_minutes": 3}, [PHOTO | {"instructions": steps}])


def test_short_steps_fit_budget():
    assert titles({}, [PHOTO | {"instructions": "先观察30秒，再拍摄两分钟。"}])


def test_scope_of_constraints():
    assert set(titles({"description": "推荐几个活动，别太累"})) == set(titles({"intensity": "low"}))
    assert titles({"description": "我只想摄影", "interests": ["跑步"]}) == [PHOTO["title"]]
    assert titles({"description": "仅限五分钟"}) == titles({"available_minutes": 5})
    assert titles({"description": "不要跑步的室内活动"}) == titles({"location": "indoor"})


@pytest.mark.parametrize(
    "description", ["不想用我的手机", "不用手机的，别拍照", "不想用自己的手机拍照"]
)
def test_material_negation_scope(description):
    assert not titles({"description": description}, [PHOTO])


def test_banned_subject_does_not_exclude_every_low_intensity_activity():
    assert PHOTO["title"] in titles({"description": "不要慢走"})
    assert not titles({"description": "不要cat-tech"}, [UNKNOWN | {"category_id": "cat-tech"}])
