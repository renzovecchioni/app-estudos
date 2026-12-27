"""`EXPLAIN (ANALYZE, BUFFERS)` das consultas que o produto de fato executa.

Uso (em apps/api, depois de `load_seed.py` e `load_seed_explain.py`):
    .venv/bin/python scripts/explain_queries.py             # tabela em Markdown
    .venv/bin/python scripts/explain_queries.py --plan busca # planos dos casos com "busca"

Nada e reescrito aqui: cada caso chama a funcao do servico (ou do router), o SQL emitido e
capturado e depois explicado com os mesmos parametros. Tudo corre em transacao desfeita no fim,
inclusive o `claim` e a varredura. Recusa banco cujo nome nao termine em `_load`.

Criterio: nenhum `Seq Scan` em tabela com mais de 10 mil linhas e nenhum comando acima de 100 ms
(execucao mais planejamento). Sai com codigo 1 se algum caso falhar, fora os `ACCEPTED_SCANS`.
"""

import argparse
import asyncio
import json
import sys
from datetime import UTC, datetime

from load_common import load_database_url, uid

MAX_MS = 100
BIG_TABLE = 10_000
RUNS = 3  # a primeira aquece o cache; vale a menor das demais
# `Seq Scan` aceito (motivo em docs/validacao/2026-12-fase-7.md); o limite de tempo segue valendo.
ACCEPTED_SCANS = {
    "busca users, termo comum": {"users"},
    "busca users, 2 letras": {"users"},
    # Cruzar todos os arquivos com quem os referencia le essas tabelas; o plano escolhe quais.
    "varredura de arquivos": {
        "ai_message_files",
        "communities",
        "materials",
        "message_attachments",
        "post_attachments",
        "recordings",
        "users",
    },
}


def cases():
    """(nome, corrotina que recebe a sessao). Importa a aplicacao: so depois da recusa."""
    from estudos.core import jobs
    from estudos.modules.activity import router as activity
    from estudos.modules.communities import messages
    from estudos.modules.files.service import sweep_unused_files
    from estudos.modules.learn import service as learn
    from estudos.modules.social import comments, feed, search
    from estudos.modules.subjects.models import Subject
    from estudos.modules.users.models import User

    heavy, newbie = uid("user", 1), uid("user", 999_999)
    now = datetime.now(UTC)

    def as_user(user_id, fn):
        async def run(session, factory):
            await fn(session, await session.get_one(User, user_id))

        return run

    async def following_page_2(session, user):
        first = await feed.following_feed(session, user, None)
        await feed.following_feed(session, user, first.next_cursor)

    async def channel_page_2(session, user):
        first = await messages.list_messages(session, user, uid("channel", 0), None)
        await messages.list_messages(session, user, uid("channel", 0), first.next_cursor)

    async def comments_page_2(session, user):
        first = await comments.list_comments(session, user, uid("post", 1), None)
        await comments.list_comments(session, user, uid("post", 1), first.next_cursor)

    async def overview(session, user, period):
        subject = await session.get_one(Subject, uid("subject", 0))
        await learn.build_overview(session, user, subject, period, now)

    def searching(kind, term):
        return as_user(heavy, lambda s, u: search.search(s, u, term, kind))

    async def claim(session, factory):
        await jobs.claim(session, None, "explain", now)

    class NoStorage:
        async def delete(self, key):
            pass

    async def sweep(session, factory):
        await sweep_unused_files(factory, NoStorage(), now)

    out = [
        (f"feed seguindo, {name}", as_user(uid("user", index), following_page_2))
        for name, index in (
            ("5 mil seguidos", 999_995),
            ("10 mil seguidos", 999_990),
            ("so comunidade grande parada", 999_998),
        )
    ]
    out += [
        ("feed seguindo", as_user(heavy, lambda s, u: feed.following_feed(s, u, None))),
        ("feed seguindo, pagina 2", as_user(heavy, following_page_2)),
        (
            "feed seguindo, sem seguir ninguem",
            as_user(newbie, lambda s, u: feed.following_feed(s, u, None)),
        ),
        ("feed para voce", as_user(heavy, lambda s, u: feed.for_you_feed(s, u, 0))),
        ("feed para voce, pagina 3", as_user(heavy, lambda s, u: feed.for_you_feed(s, u, 2))),
    ]
    out.append(("busca users, termo seletivo", searching("users", "x19999")))
    for kind, common, rare in (
        ("users", "extra", "zzzinexistente"),
        ("posts", "prova", "zzzinexistente"),
        ("subjects", "propria", "zzzinexistente"),
        ("topics", "topico", "zzzinexistente"),
        ("questions", "questao", "zzzinexistente"),
        ("communities", "grupo", "zzzinexistente"),
    ):
        out.append((f"busca {kind}, termo comum", searching(kind, common)))
        out.append((f"busca {kind}, sem resultado", searching(kind, rare)))
        out.append((f"busca {kind}, 2 letras", searching(kind, "qz")))
    out += [
        ("mensagens do canal", as_user(heavy, channel_page_2)),
        ("comentarios do post", as_user(heavy, comments_page_2)),
        (
            "calendario",
            as_user(heavy, lambda s, u: activity.get_calendar(u, s, now.strftime("%Y-%m"))),
        ),
        ("sequencia", as_user(heavy, lambda s, u: activity.get_streak(u, s))),
        ("overview da materia, semana", as_user(heavy, lambda s, u: overview(s, u, "week"))),
        ("overview da materia, tudo", as_user(heavy, lambda s, u: overview(s, u, "all"))),
        (
            "overview geral",
            as_user(heavy, lambda s, u: learn.build_global_overview(s, u, "all", now)),
        ),
        ("cartoes das materias", as_user(heavy, learn.subject_cards)),
        ("claim do worker", claim),
        ("varredura de arquivos", sweep),
    ]
    return out


async def capture(engine, run) -> list[tuple[str, tuple]]:
    """Os comandos (um de cada texto) que `run` emite, numa transacao desfeita."""
    from sqlalchemy import event
    from sqlalchemy.ext.asyncio import AsyncSession

    found: dict[str, tuple] = {}
    settings: list[str] = []  # `SET LOCAL` emitidos antes do comando: valem no `explain` tambem

    def listener(conn, cursor, statement, parameters, context, executemany):
        if statement.startswith("SET LOCAL"):
            settings.append(statement)
        elif statement.lstrip().split(None, 1)[0] in (
            "SELECT",
            "UPDATE",
            "DELETE",
            "INSERT",
            "WITH",
        ):
            found.setdefault(statement, (parameters, tuple(settings)))

    async with engine.connect() as conn:
        transaction = await conn.begin()

        def factory():
            return AsyncSession(
                bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint"
            )

        event.listen(engine.sync_engine, "before_cursor_execute", listener)
        try:
            async with factory() as session:
                await run(session, factory)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", listener)
            await transaction.rollback()
    return [(statement, *value) for statement, value in found.items()]


async def explain(engine, statement: str, parameters, settings: tuple, fmt: str):
    best = None
    for attempt in range(RUNS):
        async with engine.connect() as conn:
            transaction = await conn.begin()
            for setting in settings:
                await conn.exec_driver_sql(setting)
            result = await conn.exec_driver_sql(
                f"EXPLAIN (ANALYZE, BUFFERS, FORMAT {fmt}) {statement}", parameters
            )
            rows = result.scalars().all()
            await transaction.rollback()
        if fmt == "TEXT":
            return "\n".join(rows)
        plan = rows[0]
        plan = (json.loads(plan) if isinstance(plan, str) else plan)[0]
        plan["ms"] = plan["Execution Time"] + plan["Planning Time"]
        if attempt and (best is None or plan["ms"] < best["ms"]):
            best = plan
    return best


def seq_scans(node: dict) -> set[str]:
    # `Actual Loops` zero: alternativa do plano que nao rodou, nao leu nada.
    scanned = node["Node Type"] == "Seq Scan" and node["Actual Loops"] > 0
    found = {node["Relation Name"]} if scanned else set()
    for child in node.get("Plans", []):
        found |= seq_scans(child)
    return found


async def main(args) -> int:
    from sqlalchemy import text

    from estudos.core.db import engine

    async with engine.connect() as conn:
        if not (await conn.scalar(text("SELECT current_database()"))).endswith("_load"):
            raise RuntimeError("Banco recusado: o servidor nao abriu um banco '_load'")
        sizes = dict(
            (
                await conn.execute(
                    text(
                        "SELECT relname, reltuples::bigint FROM pg_class WHERE relkind = 'r'"
                        " AND relnamespace = 'public'::regnamespace"
                    )
                )
            ).all()
        )

    failed = 0
    if not args.plan:
        print("| Operacao | comandos | mais lento (ms) | soma (ms) | Seq Scan > 10 mil linhas |")
        print("| --- | --- | --- | --- | --- |")
    for name, run in cases():
        if args.plan and args.plan not in name:
            continue
        statements = await capture(engine, run)
        if args.plan:
            for statement, parameters, settings in statements:
                print(f"\n=== {name}\n{statement}\n{parameters}")
                print(await explain(engine, statement, parameters, settings, "TEXT"))
            continue
        plans = [await explain(engine, *found, "JSON") for found in statements]
        scanned = set().union(*(seq_scans(p["Plan"]) for p in plans))
        big = sorted(t for t in scanned if sizes.get(t, 0) > BIG_TABLE)
        slowest = max(p["ms"] for p in plans)
        new_scans = set(big) - ACCEPTED_SCANS.get(name, set())
        failed += bool(new_scans) or slowest > MAX_MS
        print(
            f"| {name} | {len(plans)} | {slowest:.1f} | {sum(p['ms'] for p in plans):.1f}"
            f" | {', '.join(big) or 'nao'} |"
        )
    await engine.dispose()
    if failed:
        print(f"\n{failed} operacao(oes) fora do criterio", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", help="mostra o SQL e o plano dos casos cujo nome contem o texto")
    arguments = parser.parse_args()
    load_database_url()
    sys.exit(asyncio.run(main(arguments)))
