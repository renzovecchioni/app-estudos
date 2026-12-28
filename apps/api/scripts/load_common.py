"""Partilhado pelos scripts de carga: recusa de banco errado e ids deterministicos.

Nao importa a aplicacao: a recusa tem de acontecer antes de qualquer conexao.
"""

import os
from uuid import UUID, uuid5

from sqlalchemy.engine import make_url

DEFAULT_URL = "postgresql+asyncpg://estudos@127.0.0.1:5434/estudos_load"
USERS = 500
_NAMESPACE = UUID("5b0d7c1e-6a53-4f53-9d0a-1f6f3a4c9e10")


def assert_safe_load_database(url: str) -> None:
    """`RuntimeError` a menos que o nome do banco termine em `_load`.

    `database` na query tambem conta: o asyncpg o usaria no lugar do nome no caminho da URL.
    """
    parsed = make_url(url)
    in_query = parsed.query.get("database", ())
    names = [parsed.database, *([in_query] if isinstance(in_query, str) else in_query)]
    for name in names:
        if not (name or "").endswith("_load"):
            raise RuntimeError(
                f"Banco recusado: '{name or 'sem nome'}'. Os scripts de carga apagam e enchem o"
                " banco, entao o nome dele precisa terminar em '_load'."
                " Confira LOAD_DATABASE_URL."
            )


def load_database_url() -> str:
    """A URL conferida, ja posta em `DATABASE_URL`. Chame antes de importar `estudos`."""
    url = os.environ.get("LOAD_DATABASE_URL", DEFAULT_URL)
    assert_safe_load_database(url)
    os.environ["DATABASE_URL"] = url
    return url


def uid(kind: str, index: int) -> UUID:
    """O id do usuario, canal etc. de numero `index`: o `load_test.py` os calcula sem consultar."""
    return uuid5(_NAMESPACE, f"{kind}-{index}")
