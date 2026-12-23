"""Contagem de consultas SQL de uma requisicao (testes de N+1)."""

from sqlalchemy import event

from estudos.core.db import engine


async def count_queries(coro) -> tuple[int, object]:
    """Executa `coro` e devolve (quantidade de consultas ao banco, resultado)."""
    statements: list[str] = []

    def on_execute(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", on_execute)
    try:
        result = await coro
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", on_execute)
    return len(statements), result
