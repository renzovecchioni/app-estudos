from datetime import UTC, datetime, timedelta

from estudos.modules.reviews.scheduler import INTERVALS_DAYS, next_review

NOW = datetime(2026, 1, 1, 12, tzinfo=UTC)


def test_first_attempt_correct_schedules_first_interval():
    stage, due = next_review(None, correct_without_hint=True, now=NOW)
    assert stage == 0
    assert due == NOW + timedelta(days=INTERVALS_DAYS[0])


def test_first_attempt_wrong_schedules_first_interval():
    stage, due = next_review(None, correct_without_hint=False, now=NOW)
    assert stage == 0
    assert due == NOW + timedelta(days=1)


def test_correct_without_hint_advances_stage():
    stage, due = next_review(1, correct_without_hint=True, now=NOW)
    assert stage == 2
    assert due == NOW + timedelta(days=INTERVALS_DAYS[2])


def test_stage_caps_at_last_interval():
    last = len(INTERVALS_DAYS) - 1
    stage, due = next_review(last, correct_without_hint=True, now=NOW)
    assert stage == last
    assert due == NOW + timedelta(days=INTERVALS_DAYS[last])


def test_wrong_or_hinted_resets_to_first_stage():
    for start in range(len(INTERVALS_DAYS)):
        stage, due = next_review(start, correct_without_hint=False, now=NOW)
        assert stage == 0
        assert due == NOW + timedelta(days=INTERVALS_DAYS[0])
