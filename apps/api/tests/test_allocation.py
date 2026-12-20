import pytest

from estudos.modules.today.allocation import allocate_minutes


def test_default_split_25_50_25():
    assert allocate_minutes(20) == {"review": 5, "new": 10, "correction": 5}


def test_remainder_goes_to_new_questions_and_total_is_preserved():
    result = allocate_minutes(23)
    assert sum(result.values()) == 23
    assert result["new"] >= result["review"]


def test_zero_minutes():
    assert allocate_minutes(0) == {"review": 0, "new": 0, "correction": 0}


def test_redistribute_moves_unused_minutes_to_buckets_with_demand():
    # sem erros a corrigir e sem revisoes vencidas: tudo vira questoes novas
    result = allocate_minutes(20, demand={"review": 0, "new": 100, "correction": 0})
    assert result == {"review": 0, "new": 20, "correction": 0}


def test_redistribute_respects_demand_caps():
    result = allocate_minutes(20, demand={"review": 1, "new": 100, "correction": 2})
    assert result["review"] == 1 * 2 and result["correction"] == 2 * 2
    assert sum(result.values()) == 20


def test_redistribute_when_demand_is_less_than_time_leaves_minutes_unused():
    result = allocate_minutes(20, demand={"review": 1, "new": 1, "correction": 1})
    assert sum(result.values()) == 6  # 3 itens x 2 min; nao inventa tarefa


def test_negative_minutes_rejected():
    with pytest.raises(ValueError):
        allocate_minutes(-1)
