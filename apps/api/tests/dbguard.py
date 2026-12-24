"""Impede que a suite rode contra um banco que nao seja de teste."""

from sqlalchemy.engine import make_url


def assert_safe_test_database(url: str) -> None:
    """`RuntimeError` a menos que o nome do banco termine em `_test`.

    `database` na query tambem conta: o asyncpg o usaria no lugar do nome no caminho da URL.
    """
    parsed = make_url(url)
    in_query = parsed.query.get("database", ())
    names = [parsed.database, *([in_query] if isinstance(in_query, str) else in_query)]
    for name in names:
        if not (name or "").endswith("_test"):
            raise RuntimeError(
                f"Banco recusado: '{name or 'sem nome'}'. A suite apaga o schema e todos os dados"
                " do banco que usa, entao o nome dele precisa terminar em '_test'."
                " Confira TEST_DATABASE_URL."
            )
