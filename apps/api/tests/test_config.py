import pytest
from pydantic import ValidationError

from estudos.core.config import Settings


def test_short_jwt_secret_is_rejected():
    with pytest.raises(ValidationError):
        Settings(jwt_secret="curto", _env_file=None)


def test_long_jwt_secret_is_accepted():
    assert Settings(jwt_secret="x" * 32, _env_file=None).jwt_secret == "x" * 32
