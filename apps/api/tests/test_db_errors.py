"""Erro do banco nunca carrega o texto do usuário (defesa em profundidade: `core/db.py`)."""

import logging

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from estudos.core.db import SessionLocal
from estudos.modules.users.models import User

MARKER = "SEGREDO-DO-ALUNO"


async def _codec_error(s):  # o driver recusa o valor antes de mandar ao servidor
    await s.execute(select(text(":v").bindparams(v=f"{MARKER}\ud83d")))


async def _wrong_type(s):
    await s.execute(text("SELECT CAST(:v AS integer)"), {"v": MARKER})


async def _json_error(s):  # o servidor recusa o escape do surrogate
    await s.execute(select(text("CAST(:v AS jsonb)")), {"v": f'{{"a": "{MARKER}\\ud83d"}}'})


async def _unique_error(s):  # o DETAIL do Postgres repete o valor da chave
    for _ in range(2):
        s.add(User(email=f"{MARKER}@example.com", password_hash="x"))
        await s.flush()


@pytest.mark.parametrize("trigger", [_codec_error, _wrong_type, _json_error, _unique_error])
async def test_database_error_never_carries_the_user_text(trigger, caplog):
    with pytest.raises(DBAPIError) as caught:
        async with SessionLocal() as s:
            await trigger(s)
    exc = caught.value
    logging.getLogger("teste").error("falhou", exc_info=exc)
    for shown in (str(exc), repr(exc), caplog.text):
        assert MARKER not in shown, shown
