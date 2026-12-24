"""Fila de denuncias para o operador. Nao ha painel nem rota para isto.

Uso:
    .venv/bin/python scripts/reports.py list [--open]
    .venv/bin/python scripts/reports.py hide <post|comment|message> <id>
    .venv/bin/python scripts/reports.py restore <post|comment|message> <id>
    .venv/bin/python scripts/reports.py dismiss <report_id>

`list` mostra id, tipo, alvo, motivo, denunciantes distintos com denuncia aberta naquele alvo,
status, estado do alvo e um trecho do conteudo (uma linha, ate 80 caracteres; caracteres de
controle viram espaco, entao texto de usuario nunca vira sequencia de escape no terminal). De
mensagem de canal mostra tambem comunidade, canal e autor, e o trecho vai ate 200 caracteres,
INCLUSIVE de comunidades e canais privados: sem ler o texto o operador nao tem como julgar.
`hide` oculta sem precisar de denuncias; `restore` devolve a visibilidade e dispensa as
denuncias abertas do alvo (nunca ressuscita conteudo apagado); `dismiss` dispensa uma denuncia
sem ocultar nem restaurar. Saida 0 em sucesso, 1 em erro (mensagem no stderr).

Pendencia do produto: QUEM executa a moderacao (e com que prazo) ainda nao foi definido.
Usa o banco de `DATABASE_URL` com um engine proprio (nao o da aplicacao).
"""

import argparse
import asyncio
import sys
import unicodedata
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from estudos import models  # noqa: F401  (registra todas as tabelas no mapper)
from estudos.core.config import get_settings
from estudos.modules.communities.models import Channel, Community, Message
from estudos.modules.moderation import service
from estudos.modules.moderation.models import Report
from estudos.modules.social.models import Comment, Post
from estudos.modules.users.models import User

SNIPPET = 80
MESSAGE_SNIPPET = 200


def one_line(text: str, limit: int = SNIPPET) -> str:
    """Texto de usuario seguro para o terminal: controle/separadores viram espaco, uma linha."""
    cleaned = "".join(
        " "
        if unicodedata.category(ch)[0] == "C" or unicodedata.category(ch) in ("Zl", "Zp")
        else ch
        for ch in text
    )
    flat = " ".join(cleaned.split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


def _state(target: Post | Comment | Message) -> str:
    return "apagado" if target.deleted_at else ("oculto" if target.hidden_at else "visivel")


def _username(user: User) -> str:
    return f"@{user.username}" if user.username else "(sem username)"


async def _snippets(session: AsyncSession, rows: Sequence[Report]) -> dict[tuple, str]:
    """(tipo, alvo) -> "[estado] trecho" de cada alvo, com uma consulta por tipo."""
    out: dict[tuple, str] = {}
    ids = {
        t: {r.target_id for r in rows if r.target_type == t} for t in ("post", "comment", "message")
    }
    users = {r.target_id for r in rows if r.target_type == "user"}
    if ids["post"]:
        for p in await session.scalars(select(Post).where(Post.id.in_(ids["post"]))):
            out[("post", p.id)] = f"[{_state(p)}] {one_line(p.body or p.title or '(sem texto)')}"
    if ids["comment"]:
        for c in await session.scalars(select(Comment).where(Comment.id.in_(ids["comment"]))):
            out[("comment", c.id)] = f"[{_state(c)}] {one_line(c.body)}"
    if ids["message"]:
        # Sem filtrar canal ou comunidade apagados: a denuncia continua a ser julgada.
        found = await session.execute(
            select(Message, Channel.name, Community.name, User)
            .join(Channel, Channel.id == Message.channel_id)
            .join(Community, Community.id == Channel.community_id)
            .join(User, User.id == Message.author_id)
            .where(Message.id.in_(ids["message"]))
        )
        for m, channel, community, author in found:
            body = one_line(m.body or "(sem texto)", MESSAGE_SNIPPET)
            out[("message", m.id)] = (
                f"[{_state(m)}] {one_line(community)} / #{one_line(channel)} / "
                f"{_username(author)}: {body}"
            )
    if users:
        for u in await session.scalars(select(User).where(User.id.in_(users))):
            out[("user", u.id)] = f"[usuario] {one_line(_username(u))}"
    return out


async def list_reports(session: AsyncSession, only_open: bool) -> None:
    open_counts = (
        select(
            Report.target_type,
            Report.target_id,
            func.count(func.distinct(Report.reporter_id)).label("n"),
        )
        .where(Report.status == "open")
        .group_by(Report.target_type, Report.target_id)
        .subquery()
    )
    query = (
        select(Report, func.coalesce(open_counts.c.n, 0))
        .outerjoin(
            open_counts,
            (open_counts.c.target_type == Report.target_type)
            & (open_counts.c.target_id == Report.target_id),
        )
        .order_by(Report.created_at, Report.id)
    )
    if only_open:
        query = query.where(Report.status == "open")
    rows = (await session.execute(query)).all()
    if not rows:
        print("Nenhuma denuncia.")
        return
    snippets = await _snippets(session, [r for r, _ in rows])
    for r, n in rows:
        snippet = snippets.get((r.target_type, r.target_id), "[inexistente]")
        print(
            f"{r.id} | {r.target_type} | {r.target_id} | {r.reason} | "
            f"{n} denunciante(s) aberto(s) | {r.status} | {snippet}"
        )


def _parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="reports.py", description="Fila de denuncias")
    sub = ap.add_subparsers(dest="command", required=True)
    lst = sub.add_parser("list", help="lista as denuncias")
    lst.add_argument("--open", action="store_true", help="so as abertas")
    for name in ("hide", "restore"):
        cmd = sub.add_parser(name, help=f"{name} um post, comentario ou mensagem")
        cmd.add_argument("target_type", choices=["post", "comment", "message"])
        cmd.add_argument("target_id", type=UUID)
    dismiss = sub.add_parser("dismiss", help="dispensa uma denuncia")
    dismiss.add_argument("report_id", type=UUID)
    return ap


async def run(args: argparse.Namespace) -> int:
    engine = create_async_engine(get_settings().database_url)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            try:
                if args.command == "list":
                    await list_reports(session, args.open)
                elif args.command == "dismiss":
                    await service.resolve(session, args.report_id, "dismissed")
                    print(f"Denuncia {args.report_id} dispensada.")
                else:
                    hidden = args.command == "hide"
                    await service.set_hidden(session, args.target_type, args.target_id, hidden)
                    done = "ocultado" if hidden else "restaurado"
                    print(f"{args.target_type} {args.target_id} {done}.")
            except service.ModerationError as exc:
                print(f"Erro: {exc}", file=sys.stderr)
                return 1
    finally:
        await engine.dispose()
    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        args = _parser().parse_args(argv)
    except SystemExit as exc:  # argumento invalido: argparse ja escreveu a mensagem
        return 1 if exc.code else 0
    return asyncio.run(run(args))


if __name__ == "__main__":
    sys.exit(main())
