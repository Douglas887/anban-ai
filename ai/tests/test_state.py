from datetime import date, datetime

import pytest

from anban_ai.state import TurnState, comparisons, overview

NOW = datetime.fromisoformat("2026-12-16T11:00:00+08:00")
TODAY = "2026-12-16"
SLEEP = {
    "metric": "sleep_duration",
    "unit": "min",
    "source": "band",
    "status": "available",
    "value": 420,
}
BASELINE = {
    "metric": "sleep_duration",
    "unit": "min",
    "label": "stable",
    "valid_days": 7,
    "days": 7,
    "mean": 420,
}


@pytest.mark.parametrize(
    "text,expected",
    [
        ("我觉得有点累，心情不好", ["有点累", "心情不好"]),
        ("我不是很累，现在精力充沛", ["精力充沛"]),
        ("我没睡好，压力很大", ["没睡好", "压力很大"]),
        ("我不累，也不焦虑", ["不累", "不焦虑"]),
    ],
)
def test_current_self_report(text, expected):
    cues = TurnState.parse(text).reports
    assert set(expected) <= set(cues.values())
    assert "很累" not in cues.values() and "焦虑" not in cues.values()


@pytest.mark.parametrize(
    "text",
    [
        "我室友很累",
        "如果我很累怎么办",
        "推荐点别太累的活动",
        "手环说我很累",
        "你是不是有点累？",
        "昨天很累",
    ],
)
def test_not_a_current_self_report(text):
    assert not TurnState.parse(text).reports


@pytest.mark.parametrize(
    "changes",
    [
        {"value": None},
        {"value": -12},
        {"value": float("inf")},
        {"unit": "bpm"},
        {"measured_at": "2026-12-16T13:00:00+08:00"},
        {"synced_at": "2026-12-17T07:00:00+08:00"},
        {"measured_at": "2026-12-15T11:00:00+08:00"},
    ],
)
def test_inconsistent_reading(changes):
    health = overview({"day": TODAY, "values": [{**SLEEP, **changes}]}, NOW)
    assert "value" not in health["values"][0]


def test_zero_is_real_and_duplicates_are_ambiguous():
    zero = {**SLEEP, "metric": "steps", "unit": "steps", "value": 0}
    health = overview({"day": TODAY, "values": [zero, SLEEP, {**SLEEP, "value": 430}]}, NOW)
    assert health["values"][0]["value"] == 0
    assert all("value" not in v for v in health["values"][1:])


@pytest.mark.parametrize(
    "changes",
    [
        {"label": "missing"},
        {"label": "outdated"},
        {"label": "insufficient_data"},
        {"valid_days": 6},
        {"valid_days": 9},
        {"unit": "h"},
        {"mean": -1},
        {"mean": float("inf")},
    ],
)
def test_invalid_reference_does_not_leak_mean(changes):
    result = comparisons(SLEEP, [{**BASELINE, **changes}], date.fromisoformat(TODAY), NOW)
    assert "mean" not in result[0] and "difference" not in result[0]


def test_unconfirmed_label_keeps_descriptive_mean_only():
    row = {**BASELINE, "label": "incomparable", "mean": 451}
    result = comparisons(SLEEP, [row], NOW.date(), NOW)
    assert result[0]["mean"] == 451 and "difference" not in result[0]
    assert result[0]["status"] == "incomparable"


@pytest.mark.parametrize("metric,unit", [("steps", "steps"), ("activity_duration", "min")])
def test_same_cutoff_required(metric, unit):
    reading = {**SLEEP, "metric": metric, "unit": unit, "value": 0}
    ref = {**BASELINE, "metric": metric, "unit": unit}
    assert not comparisons(reading, [ref], NOW.date(), NOW)
    result = comparisons(reading, [ref], date(2026, 12, 15), NOW)
    assert result[0]["difference"] == -420


@pytest.mark.parametrize(
    "text",
    [
        "手环这条不太准确",
        "昨晚的手表读数有问题",
        "别用昨天的心率",
        "昨晚没有戴手环",
        "这次数据不可信",
    ],
)
def test_explicit_correction_phrases(text):
    assert TurnState.parse(text).disputed


def test_replacement_is_current_and_explicit():
    assert TurnState.parse("之前有点累，但我现在很有精神").reports == {"精力": "很有精神"}
    assert TurnState.parse("他说自己很难过，我不累").reports == {"精力": "不累"}


def test_same_day_totals_are_not_daily_comparisons():
    row = {**SLEEP, "metric": "steps", "unit": "steps"}
    result = overview({"day": TODAY, "values": [row]}, NOW)
    assert result["values"][0]["comparison_status"] == "incomparable"


def test_bad_time_sequence_and_nonfinite_number_never_reach_comparison():
    row = {
        **SLEEP,
        "synced_at": "2026-12-16T05:00:00+08:00",
        "measured_at": "2026-12-16T06:00:00+08:00",
    }
    result = overview({"day": TODAY, "values": [row]}, NOW)
    assert "value" not in result["values"][0]
    assert "mean" not in comparisons(SLEEP, [{**BASELINE, "mean": 10**400}], NOW.date(), NOW)[0]


@pytest.mark.parametrize(
    "changes",
    [
        {"source": "  "},
        {"value": 1441},
        {"metric": "activity_duration", "value": 2000},
        {"metric": "steps", "unit": "steps", "value": 123.5},
        {"metric": "heart_rate", "unit": "bpm", "value": 9999},
        {
            "metric": "heart_rate",
            "unit": "bpm",
            "value": 89,
            "measured_at": "2026-12-16T08:00:00+08:00",
            "synced_at": "2026-12-16T10:58:00+08:00",
        },
        {"synced_at": "2026-12-15T09:00:00+08:00"},
    ],
)
def test_calibration_excludes_unreliable_data(changes):
    row = overview({"day": TODAY, "values": [SLEEP | changes]}, NOW)["values"][0]
    assert row["status"] != "available" and "value" not in row


def test_calibration_replay_and_conflict_are_distinct():
    one = SLEEP | {"measured_at": "2026-12-16T06:00:00+08:00"}
    repeated = overview({"day": TODAY, "values": [one, dict(one)]}, NOW)
    assert [r.get("value") for r in repeated["values"]] == [420]
    conflict = overview({"day": TODAY, "values": [one, one | {"value": 330}]}, NOW)
    assert all(r.get("reason") == "conflict" and "value" not in r for r in conflict["values"])


def test_calibration_bad_baseline_and_valid_past_day():
    assert "difference" not in comparisons(SLEEP, [BASELINE | {"mean": 2000}], NOW.date(), NOW)[0]
    previous = SLEEP | {
        "metric": "heart_rate",
        "unit": "bpm",
        "value": 77,
        "measured_at": "2026-12-15T10:00:00+08:00",
    }
    assert overview({"day": "2026-12-15", "values": [previous]}, NOW)["values"][0]["value"] == 77
