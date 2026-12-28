"""Recria o banco de carga e o enche com dados sinteticos.

Uso (em apps/api, com o banco `estudos_load` ja criado):
    .venv/bin/python scripts/load_seed.py

APAGA o schema do banco em `LOAD_DATABASE_URL` (padrao `estudos_load`); recusa qualquer nome que
nao termine em `_load`. O schema vem de `Base.metadata.create_all`, nao das migrations.

Gera 500 usuarios, 5.000 posts nos ultimos 30 dias, 5 comunidades e 20.000 mensagens. Todos os
usuarios sao membros ativos da comunidade 0, cujo canal 0 e o do teste de WebSocket.
"""

import asyncio
import random
from datetime import UTC, date, datetime, timedelta

from load_common import USERS, load_database_url, uid

SUBJECTS = 10
POSTS = 5_000
COMMUNITIES = 5
CHANNELS_PER_COMMUNITY = 3
MESSAGES = 20_000
FOLLOWS_PER_USER = 30
SUPPORTS_PER_POST = 6
COMMENTS = 8_000
BATCH = 1_000
WORDS = (
    "prova revisao probabilidade funcao limite derivada redacao historia quimica fisica duvida"
    " resumo mapa questao gabarito semana meta estudo foco treino simulado"
).split()


def _text(rng: random.Random, words: int) -> str:
    return " ".join(rng.choices(WORDS, k=words))


async def seed() -> None:
    from sqlalchemy import insert, text

    from estudos import models as m
    from estudos.core.db import engine
    from estudos.core.security import hash_password

    rng = random.Random(9)
    now = datetime.now(UTC)

    def ago(days: float) -> datetime:
        return now - timedelta(seconds=rng.uniform(0, days * 86_400))

    async with engine.begin() as conn:
        if not (await conn.scalar(text("SELECT current_database()"))).endswith("_load"):
            raise RuntimeError("Banco recusado: o servidor nao abriu um banco '_load'")

        async def add(model, rows: list[dict]) -> None:
            for start in range(0, len(rows), BATCH):
                await conn.execute(insert(model), rows[start : start + BATCH])

        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS unaccent"))
        await conn.run_sync(m.Base.metadata.create_all)

        password = hash_password("senha-de-carga-123")
        await add(
            m.User,
            [
                {
                    "id": uid("user", i),
                    "email": f"carga{i}@example.com",
                    "password_hash": password,
                    "birth_date": date(1998, 1, 1),
                    "username": f"carga{i}",
                    "display_name": f"Carga {i}",
                    "profile_visibility": "public" if i % 3 else "followers",
                    "search_text": f"carga{i} carga {i}",
                }
                for i in range(USERS)
            ],
        )
        await add(
            m.Subject, [{"id": uid("subject", i), "name": f"Materia {i}"} for i in range(SUBJECTS)]
        )
        await add(
            m.Topic,
            [
                {"id": uid("topic", i), "subject_id": uid("subject", i), "name": f"Assunto {i}"}
                for i in range(SUBJECTS)
            ],
        )
        await add(
            m.Enrollment,
            [
                {"user_id": uid("user", u), "subject_id": uid("subject", s), "daily_minutes": 20}
                for u in range(USERS)
                for s in rng.sample(range(SUBJECTS), 3)
            ],
        )
        await add(
            m.Follow,
            [
                {
                    "follower_id": uid("user", u),
                    "followee_id": uid("user", v),
                    "status": "accepted",
                }
                for u in range(USERS)
                for v in rng.sample([x for x in range(USERS) if x != u], FOLLOWS_PER_USER)
            ],
        )
        await add(
            m.Block,
            [
                {"blocker_id": uid("user", u), "blocked_id": uid("user", (u + 7) % USERS)}
                for u in range(0, USERS, 10)
            ],
        )

        await add(
            m.Community,
            [
                {
                    "id": uid("community", c),
                    "name": f"Comunidade {c}",
                    "category": "enem",
                    "visibility": "private" if c == 4 else "public",
                    "join_policy": "invite" if c == 4 else "open",
                    "created_by": uid("user", c),
                    "search_text": f"comunidade {c}",
                }
                for c in range(COMMUNITIES)
            ],
        )
        members = {
            c: range(USERS) if c == 0 else sorted({c, *rng.sample(range(USERS), 150)})
            for c in range(COMMUNITIES)
        }
        await add(
            m.CommunityMember,
            [
                {
                    "community_id": uid("community", c),
                    "user_id": uid("user", u),
                    "role": "admin" if u == c else "member",
                    "status": "active",
                }
                for c in range(COMMUNITIES)
                for u in members[c]
            ],
        )
        # Canal `n` pertence a comunidade `n // CHANNELS_PER_COMMUNITY`.
        channels = COMMUNITIES * CHANNELS_PER_COMMUNITY
        await add(
            m.Channel,
            [
                {
                    "id": uid("channel", n),
                    "community_id": uid("community", n // CHANNELS_PER_COMMUNITY),
                    "name": f"canal-{n}",
                    "name_key": f"canal-{n}",
                    "visibility": "public",
                }
                for n in range(channels)
            ],
        )
        messages = []
        for _ in range(MESSAGES):
            n = rng.randrange(channels)
            messages.append(
                {
                    "channel_id": uid("channel", n),
                    "author_id": uid("user", rng.choice(members[n // CHANNELS_PER_COMMUNITY])),
                    "body": _text(rng, 12),
                    "created_at": ago(30),
                }
            )
        await add(m.Message, messages)

        posts = []
        for i in range(POSTS):
            author = rng.randrange(USERS)
            subject = rng.randrange(SUBJECTS)
            body = _text(rng, 30)
            community = rng.randrange(COMMUNITIES - 1) if i % 5 == 0 else None
            posts.append(
                {
                    "id": uid("post", i),
                    "author_id": uid("user", author),
                    "kind": "text",
                    "body": body,
                    "visibility": "public" if i % 4 else "followers",
                    "subject_id": uid("subject", subject),
                    "topic_id": uid("topic", subject),
                    "community_id": None if community is None else uid("community", community),
                    "search_text": body[:400],
                    "created_at": ago(30),
                }
            )
        await add(m.Post, posts)
        await add(
            m.PostSupport,
            [
                {"user_id": uid("user", u), "post_id": uid("post", p)}
                for p in range(POSTS)
                for u in rng.sample(range(USERS), rng.randrange(SUPPORTS_PER_POST * 2 + 1))
            ],
        )
        await add(
            m.Comment,
            [
                {
                    "post_id": uid("post", rng.randrange(POSTS)),
                    "author_id": uid("user", rng.randrange(USERS)),
                    "body": _text(rng, 10),
                    "created_at": ago(14),
                }
                for _ in range(COMMENTS)
            ],
        )

    async with engine.connect() as conn:  # estatisticas para o planejador, como num banco em uso
        await (await conn.execution_options(isolation_level="AUTOCOMMIT")).execute(
            text("VACUUM ANALYZE")
        )
    await engine.dispose()


if __name__ == "__main__":
    load_database_url()
    asyncio.run(seed())
    print(f"Banco de carga pronto: {USERS} usuarios, {POSTS} posts, {MESSAGES} mensagens")
