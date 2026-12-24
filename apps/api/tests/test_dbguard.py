"""A suite apaga o schema: so pode rodar em banco cujo nome termina em `_test`."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from tests.dbguard import assert_safe_test_database

BASE = "postgresql+asyncpg://estudos:segredo@127.0.0.1:5434"


@pytest.mark.parametrize("path", ["/estudos_test", "/outro_test?foo=1"])
def test_accepts_test_databases(path):
    assert_safe_test_database(BASE + path)


@pytest.mark.parametrize(
    "path,refused",
    [
        ("/estudos", "estudos"),
        ("/estudos_testing", "estudos_testing"),
        ("/estudos_test_backup", "estudos_test_backup"),
        ("/estudos?x=_test", "estudos"),
        ("/estudos?x=/outro_test", "estudos"),
        ("", "sem nome"),
        ("/", "sem nome"),
        # O asyncpg recebe a query como argumentos: `database` valeria no lugar do caminho.
        ("/estudos_test?database=estudos", "estudos"),
    ],
)
def test_refuses_any_other_database(path, refused):
    with pytest.raises(RuntimeError) as err:
        assert_safe_test_database(BASE + path)
    assert f"'{refused}'" in str(err.value) and "apaga o schema" in str(err.value)
    assert "segredo" not in str(err.value)


def test_conftest_refuses_before_opening_a_connection():
    """Porta 1, onde nada escuta: a recusa tem de vir do guard, na importacao do conftest."""
    r = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "tests/test_config.py"],
        cwd=Path(__file__).parents[1],
        env={**os.environ, "TEST_DATABASE_URL": "postgresql+asyncpg://x@127.0.0.1:1/estudos"},
        capture_output=True,
        text=True,
        timeout=60,
    )
    output = r.stdout + r.stderr
    assert r.returncode != 0 and "RuntimeError" in output and "'estudos'" in output
    assert "Connect" not in output and "passed" not in output
