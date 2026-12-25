import pytest
from pydantic import ValidationError

from estudos.core.config import Settings


def test_short_jwt_secret_is_rejected():
    with pytest.raises(ValidationError):
        Settings(jwt_secret="curto", _env_file=None)


def test_long_jwt_secret_is_accepted():
    assert Settings(jwt_secret="x" * 32, _env_file=None).jwt_secret == "x" * 32


def test_ai_prices_blank_means_no_prices():
    assert Settings(jwt_secret="x" * 32, ai_prices_json=" ", _env_file=None).ai_prices_json is None


@pytest.mark.parametrize(
    "bad",
    ["{", "[]", '{"m": 3}', '{"m": [1]}', '{"m": [1, -2]}', '{"m": [1, true]}', '{"m": [NaN, 1]}'],
)
def test_malformed_ai_prices_fail_at_startup(bad):
    with pytest.raises(ValidationError):
        Settings(jwt_secret="x" * 32, ai_prices_json=bad, _env_file=None)
