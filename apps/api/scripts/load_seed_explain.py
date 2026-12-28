"""Acrescenta volume ao banco de carga para o `explain_queries.py`.

Uso (em apps/api, logo depois do `load_seed.py`):
    .venv/bin/python scripts/load_seed_explain.py

Leva cada tabela lida pelas consultas medidas para mais de 10 mil linhas. So acrescenta, em
`LOAD_DATABASE_URL` (padrao `estudos_load`), e recusa qualquer nome que nao termine em `_load`.
Para voltar ao volume do teste de carga (Tarefa 9), rode o `load_seed.py` de novo.

O "usuario pesado" e o `carga1`: 5 mil tentativas, 2 mil sessoes, mil dias de atividade e 330
seguidos. O `novato` nao segue ninguem nem participa de comunidade (pior caso do "Seguindo").
"""

import asyncio

from load_common import load_database_url, uid

# `n` numera as linhas, para escolher uma por `1 + i % total` sem `random()` por linha.
TEMP = [
    "CREATE TEMP TABLE u AS SELECT id, row_number() OVER (ORDER BY email) n FROM users",
    "CREATE TEMP TABLE p AS SELECT id, author_id, row_number() OVER (ORDER BY id) n FROM posts",
    "CREATE TEMP TABLE q AS SELECT id, row_number() OVER (ORDER BY id) n FROM questions",
    "CREATE TEMP TABLE s AS SELECT id, owner_id, row_number() OVER (ORDER BY name) n FROM subjects",
    "CREATE TEMP TABLE c AS SELECT id, row_number() OVER (ORDER BY name) n FROM communities",
    "CREATE TEMP TABLE m AS SELECT id, channel_id, row_number() OVER (ORDER BY id) n FROM messages",
    "CREATE TEMP TABLE f AS SELECT id, owner_id, row_number() OVER (ORDER BY id) n FROM files",
]
WORDS = (
    "'{prova,revisao,probabilidade,funcao,limite,derivada,redacao,historia,quimica,fisica,duvida,"
    "resumo,mapa,questao,gabarito,semana,meta,estudo,foco,treino,simulado}'::text[]"
)


def words(seed: str, count: int = 8) -> str:
    """`count` palavras que dependem da linha (`seed`)."""
    return " || ' ' || ".join(
        f"({WORDS})[1 + ({seed} * {7 + 2 * k} + {k}) % 21]" for k in range(count)
    )


def ago(seed: str, days: int) -> str:
    return f"now() - (({seed}) * 7919 % {days * 86_400}) * interval '1 second'"


def pick(table: str, alias: str, seed: str, total: int) -> str:
    return f"JOIN {table} {alias} ON {alias}.n = 1 + ({seed}) % {total}"


async def seed() -> None:
    from sqlalchemy import text

    from estudos.core.db import engine

    heavy, newbie = uid("user", 1), uid("user", 999_999)
    catalog_topic = uid("topic", 0)
    subject0 = uid("subject", 0)

    async with engine.begin() as conn:

        async def run(sql: str) -> None:
            await conn.execute(text(sql))

        async def count(table: str) -> int:
            return await conn.scalar(text(f"SELECT count(*) FROM {table}"))

        if not (await conn.scalar(text("SELECT current_database()"))).endswith("_load"):
            raise RuntimeError("Banco recusado: o servidor nao abriu um banco '_load'")
        if await count("users") > 1000:
            raise RuntimeError("Volume ja acrescentado: rode o load_seed.py antes.")

        await run(
            "INSERT INTO users (id, email, password_hash, birth_date, username, display_name,"
            " profile_visibility, search_text)"
            " SELECT gen_random_uuid(), 'x' || i || '@example.com', 'x', date '1998-01-01',"
            " 'x' || i, 'Extra ' || i,"
            " (ARRAY['public','followers','private'])[1 + i % 3], 'x' || i || ' extra ' || i"
            " FROM generate_series(1, 20000) i"
        )
        await run(
            "INSERT INTO users (id, email, password_hash, birth_date, username)"
            f" VALUES ('{newbie}', 'novato@example.com', 'x', date '1998-01-01', 'novato')"
        )
        await run(TEMP[0])
        users = await count("u")

        await run(
            "INSERT INTO follows (follower_id, followee_id, status)"
            " SELECT a.id, b.id, CASE WHEN i % 20 = 0 THEN 'pending' ELSE 'accepted' END"
            " FROM generate_series(1, 100000) i "
            f"{pick('u', 'a', 'i', users)} {pick('u', 'b', 'i * 7 + i / 500 + 11', users)}"
            f" WHERE a.id <> b.id AND a.id <> '{newbie}' ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO follows (follower_id, followee_id, status)"
            f" SELECT '{heavy}', id, 'accepted' FROM u WHERE n % 60 = 0 AND id <> '{heavy}'"
            " ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO blocks (blocker_id, blocked_id)"
            " SELECT a.id, b.id FROM generate_series(1, 12000) i "
            f"{pick('u', 'a', 'i', users)} {pick('u', 'b', 'i * 13 + 3', users)}"
            f" WHERE a.id <> b.id AND a.id <> '{newbie}' ON CONFLICT DO NOTHING"
        )

        # materias, assuntos, questoes, matriculas, provas
        await run(
            "INSERT INTO subjects (id, owner_id, name)"
            " SELECT gen_random_uuid(), a.id, 'Propria ' || i || ' ' || "
            f"{words('i', 2)} FROM generate_series(1, 12000) i {pick('u', 'a', 'i', users)}"
        )
        await run(TEMP[3])
        subjects = await count("s")
        await run(
            "INSERT INTO topics (id, subject_id, name)"
            f" SELECT gen_random_uuid(), x.id, 'Topico ' || i || ' ' || {words('i', 2)}"
            f" FROM generate_series(1, 30000) i {pick('s', 'x', 'i', subjects)}"
        )
        await run(
            "CREATE TEMP TABLE t AS SELECT id, row_number() OVER (ORDER BY name) n FROM topics"
        )
        topics = await count("t")
        # Catalogo grande (12 mil questoes em ~500 assuntos), 400 delas no assunto 0; o resto em
        # materias proprias.
        await run(
            "INSERT INTO topics (id, subject_id, name)"
            f" SELECT gen_random_uuid(), x.id, 'Catalogo ' || i || ' ' || {words('i', 2)}"
            " FROM generate_series(1, 500) i JOIN (SELECT id, row_number() OVER (ORDER BY name) n"
            " FROM subjects WHERE owner_id IS NULL) x ON x.n = 1 + i % 10"
        )
        await run(
            "CREATE TEMP TABLE ct AS SELECT t.id, row_number() OVER (ORDER BY t.name) n"
            " FROM topics t JOIN subjects x ON x.id = t.subject_id WHERE x.owner_id IS NULL"
        )
        catalog = await count("ct")
        await run(
            "INSERT INTO questions (id, topic_id, statement, choices, correct_answer,"
            " short_solution, source)"
            f" SELECT gen_random_uuid(), CASE WHEN i <= 400 THEN '{catalog_topic}'::uuid"
            f" WHEN i <= 12000 THEN c.id ELSE x.id END, 'Questao ' || i || ' ' || {words('i', 25)},"
            " '[\"a\",\"b\"]'::jsonb, 'a', 'solucao', 'carga'"
            f" FROM generate_series(1, 30000) i {pick('t', 'x', 'i', topics)} "
            f"{pick('ct', 'c', 'i', catalog)}"
        )
        await run(TEMP[2])
        questions = await count("q")
        await run(
            "INSERT INTO enrollments (id, user_id, subject_id, daily_minutes)"
            " SELECT gen_random_uuid(), a.id, x.id, 20 FROM generate_series(1, 40000) i "
            f"{pick('u', 'a', 'i', users)} {pick('s', 'x', 'i * 11 + i / 700', subjects)}"
            " ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO enrollments (id, user_id, subject_id, daily_minutes)"
            f" VALUES (gen_random_uuid(), '{heavy}', '{subject0}', 30) ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO exams (id, user_id, subject_id, title, exam_date)"
            " SELECT gen_random_uuid(), a.id, x.id, 'Prova', current_date + (i % 200) - 100"
            " FROM generate_series(1, 20000) i "
            f"{pick('u', 'a', 'i', users)} {pick('s', 'x', 'i * 3', subjects)}"
        )

        # tentativas, sessoes, atividade, salvas
        await run(
            "INSERT INTO attempts (id, user_id, question_id, answer, is_correct, hint_used,"
            " created_at)"
            " SELECT gen_random_uuid(), a.id, x.id, 'a', i % 3 <> 0, false,"
            f" {ago('i', 365)} FROM generate_series(1, 150000) i "
            f"{pick('u', 'a', 'i', users)} {pick('q', 'x', 'i * 17', questions)}"
        )
        await run(
            "INSERT INTO attempts (id, user_id, question_id, answer, is_correct, hint_used,"
            f" created_at) SELECT gen_random_uuid(), '{heavy}', x.id, 'a', i % 3 <> 0, false,"
            f" {ago('i', 365)} FROM generate_series(1, 5000) i JOIN (SELECT id,"
            f" row_number() OVER () n FROM questions WHERE topic_id = '{catalog_topic}') x"
            " ON x.n = 1 + i % 400"
        )
        await run(
            "INSERT INTO study_sessions (id, user_id, subject_id, started_at, ended_at,"
            " studied_seconds, client_id)"
            f" SELECT gen_random_uuid(), a.id, x.id, {ago('i', 365)}, now(), 1500,"
            " gen_random_uuid() FROM generate_series(1, 100000) i "
            f"{pick('u', 'a', 'i', users)} {pick('s', 'x', 'i * 11 + i / 700', subjects)}"
        )
        await run(
            "INSERT INTO study_sessions (id, user_id, subject_id, started_at, ended_at,"
            f" studied_seconds, client_id) SELECT gen_random_uuid(), '{heavy}',"
            f" '{subject0}', {ago('i', 700)}, now(), 1500, gen_random_uuid()"
            " FROM generate_series(1, 2000) i"
        )
        await run(
            "INSERT INTO activity_days (user_id, local_date, studied_seconds,"
            " questions_answered) SELECT a.id, current_date - d, 600 * (d % 4), d % 9"
            " FROM u a CROSS JOIN generate_series(0, 9) d ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO activity_days (user_id, local_date, studied_seconds,"
            f" questions_answered) SELECT '{heavy}', current_date - d, 1800, 6"
            " FROM generate_series(0, 999) d ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO saved_questions (id, user_id, question_id)"
            " SELECT gen_random_uuid(), a.id, x.id FROM generate_series(1, 20000) i "
            f"{pick('u', 'a', 'i', users)} {pick('q', 'x', 'i * 19', questions)}"
            " ON CONFLICT DO NOTHING"
        )

        # posts e o que pende deles
        await run(
            "INSERT INTO posts (id, author_id, kind, body, visibility, search_text, created_at)"
            f" SELECT gen_random_uuid(), a.id, 'text', {words('i', 20)},"
            f" CASE WHEN i % 4 = 0 THEN 'followers' ELSE 'public' END, {words('i', 20)},"
            f" {ago('i', 90)} FROM generate_series(1, 45000) i "
            f"{pick('u', 'a', 'i * 3', users)}"
        )
        # Duas comunidades publicas grandes, com 12 mil posts cada: a 0 (todos os usuarios da carga,
        # inclusive o `carga1`), com posts recentes, e a 1, parada (tudo com mais de 100 dias), em
        # que o `antigo` e o unico a mais.
        await run(
            "UPDATE posts SET community_id = "
            f"'{uid('community', 0)}' WHERE id IN (SELECT id FROM posts WHERE community_id IS NULL"
            " AND created_at > now() - interval '60 days' ORDER BY id LIMIT 12000)"
        )
        await run(
            "INSERT INTO posts (id, author_id, kind, body, visibility, community_id, search_text,"
            f" created_at) SELECT gen_random_uuid(), a.id, 'text', {words('i', 20)}, 'public',"
            f" '{uid('community', 1)}', {words('i', 20)},"
            f" now() - interval '100 days' - (i % 7000000) * interval '1 second'"
            f" FROM generate_series(1, 12000) i {pick('u', 'a', 'i * 5', users)}"
        )
        # Leitores do "Seguindo": o parado e os que seguem 5 mil e 10 mil pessoas.
        for index, name in ((999_998, "antigo"), (999_995, "segue5000"), (999_990, "segue10000")):
            await run(
                "INSERT INTO users (id, email, password_hash, birth_date, username) VALUES"
                f" ('{uid('user', index)}', '{name}@example.com', 'x', date '1998-01-01', '{name}')"
            )
        await run(
            "INSERT INTO community_members (community_id, user_id, role, status) VALUES"
            f" ('{uid('community', 1)}', '{uid('user', 999_998)}', 'member', 'active')"
        )
        for index, total in ((999_995, 5000), (999_990, 10000)):
            await run(
                "INSERT INTO follows (follower_id, followee_id, status)"
                f" SELECT '{uid('user', index)}', id, 'accepted' FROM u ORDER BY md5(id::text)"
                f" LIMIT {total}"
            )
        await run(TEMP[1])
        posts = await count("p")
        await run(
            "INSERT INTO post_supports (user_id, post_id)"
            " SELECT a.id, x.id FROM generate_series(1, 150000) i "
            f"{pick('u', 'a', 'i', users)} {pick('p', 'x', 'i * 7 + i / 900', posts)}"
            " ON CONFLICT DO NOTHING"
        )
        for table, column, value, total in (
            ("saved_posts", "", "", 20000),
            ("post_answers", ", choice_index", ", 0", 20000),
        ):
            await run(
                f"INSERT INTO {table} (user_id, post_id{column})"
                f" SELECT a.id, x.id{value} FROM generate_series(1, {total}) i "
                f"{pick('u', 'a', 'i', users)} {pick('p', 'x', 'i * 23', posts)}"
                " ON CONFLICT DO NOTHING"
            )
        await run(
            "INSERT INTO comments (id, post_id, author_id, body, created_at)"
            f" SELECT gen_random_uuid(), x.id, a.id, {words('i', 10)}, {ago('i', 14)}"
            " FROM generate_series(1, 60000) i "
            f"{pick('u', 'a', 'i', users)} {pick('p', 'x', 'i * 29', posts)}"
        )
        # Post com muitos comentarios: 500 de topo e 3 respostas em cada.
        hot = uid("post", 1)
        await run(f"UPDATE posts SET visibility = 'public' WHERE id = '{hot}'")
        await run(
            "INSERT INTO comments (id, post_id, author_id, body, created_at)"
            f" SELECT gen_random_uuid(), '{hot}', a.id, {words('i', 10)}, {ago('i', 14)}"
            f" FROM generate_series(1, 500) i {pick('u', 'a', 'i', users)}"
        )
        await run(
            "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at)"
            " SELECT gen_random_uuid(), h.post_id, a.id, h.id, 'resposta', now()"
            f" FROM (SELECT id, post_id, row_number() OVER () n FROM comments WHERE post_id ="
            f" '{hot}' AND parent_id IS NULL) h CROSS JOIN generate_series(1, 3) r "
            f"{pick('u', 'a', 'h.n * 5 + r', users)}"
        )

        # comunidades, membros, canais, mensagens
        await run(
            "INSERT INTO communities (id, name, category, visibility, join_policy, created_by,"
            f" search_text) SELECT gen_random_uuid(), 'Grupo ' || i || ' ' || {words('i', 2)},"
            " 'enem', CASE WHEN i % 4 = 0 THEN 'private' ELSE 'public' END,"
            " CASE WHEN i % 4 = 0 THEN 'invite' ELSE 'open' END, a.id, 'grupo ' || i"
            f" FROM generate_series(1, 12000) i {pick('u', 'a', 'i', users)}"
        )
        await run(TEMP[4])
        communities = await count("c")
        # Posts espalhados por muitas comunidades, como num app em uso: com so meia duzia nas
        # estatisticas, o planejador supoe que qualquer comunidade tem um quinto dos posts.
        # (`n > 5` pula as da carga, inclusive as duas grandes.)
        await run(
            "UPDATE posts SET community_id = x.id FROM (SELECT id, row_number() OVER (ORDER BY id)"
            " n FROM posts WHERE community_id IS NULL) y JOIN c x ON x.n = 6 + y.n % 2000"
            " WHERE posts.id = y.id AND y.n <= 6000"
        )
        await run(
            "INSERT INTO community_members (community_id, user_id, role, status)"
            " SELECT x.id, a.id, 'member', CASE WHEN i % 50 = 0 THEN 'banned' ELSE 'active' END"
            " FROM generate_series(1, 60000) i "
            f"{pick('u', 'a', 'i', users)} {pick('c', 'x', 'i * 7 + i / 900', communities)}"
            f" WHERE a.id <> '{newbie}' ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO channels (id, community_id, name, name_key, visibility)"
            " SELECT gen_random_uuid(), c.id, 'geral', 'geral', 'public' FROM c"
            " WHERE c.id NOT IN (SELECT community_id FROM channels)"
        )
        await run(
            "INSERT INTO messages (id, channel_id, author_id, body, created_at)"
            f" SELECT gen_random_uuid(), '{uid('channel', 0)}', a.id, {words('i', 12)},"
            f" {ago('i', 90)} FROM generate_series(1, 30000) i "
            f"{pick('u', 'a', '1 + i % 499', users)}"
        )
        await run(
            "CREATE TEMP TABLE ch AS SELECT id, row_number() OVER (ORDER BY id) n FROM channels"
        )
        channels = await count("ch")
        await run(
            "INSERT INTO messages (id, channel_id, author_id, body, created_at)"
            f" SELECT gen_random_uuid(), x.id, a.id, {words('i', 12)}, {ago('i', 90)}"
            " FROM generate_series(1, 50000) i "
            f"{pick('u', 'a', 'i', users)} {pick('ch', 'x', 'i * 3', channels)}"
        )
        await run(TEMP[5])
        messages = await count("m")
        await run(
            "INSERT INTO message_reactions (message_id, user_id, code)"
            " SELECT x.id, a.id, 'like' FROM generate_series(1, 40000) i "
            f"{pick('u', 'a', 'i', users)} {pick('m', 'x', 'i * 3', messages)}"
            " ON CONFLICT DO NOTHING"
        )
        await run(
            "INSERT INTO message_mentions (message_id, user_id)"
            " SELECT x.id, a.id FROM generate_series(1, 20000) i "
            f"{pick('u', 'a', '1 + i % 499', users)} {pick('m', 'x', 'i * 5', messages)}"
            " ON CONFLICT DO NOTHING"
        )

        # arquivos: 45 mil usados pelos sete lugares de `files.id`, 300 sem uso
        await run(
            "INSERT INTO files (id, owner_id, storage_key, mime, size_bytes, sha256, created_at)"
            " SELECT gen_random_uuid(), a.id, 'carga/' || i, 'image/png', 10, repeat('0', 64),"
            f" {ago('i', 180)} FROM generate_series(1, 45300) i {pick('u', 'a', 'i', users)}"
        )
        await run(TEMP[6])
        # f.n 1..15000: material; ..27000: post; ..31000: mensagem; ..32000: foto;
        # ..33000: comunidade; ..34000: Tutor; ..45000: audio; o resto fica sem uso.
        await run(
            "INSERT INTO materials (id, user_id, subject_id, kind, title, file_id)"
            " SELECT gen_random_uuid(), f.owner_id, x.id, 'image', 'Material ' || f.n, f.id"
            f" FROM f {pick('s', 'x', 'f.n', subjects)} WHERE f.n <= 15000"
        )
        await run(
            "INSERT INTO materials (id, user_id, subject_id, kind, title, body)"
            " SELECT gen_random_uuid(), a.id, x.id, 'note', 'Nota ' || i, 'texto'"
            " FROM generate_series(1, 25000) i "
            f"{pick('u', 'a', 'i', users)} {pick('s', 'x', 'i', subjects)}"
        )
        await run(
            "INSERT INTO post_attachments (post_id, position, file_id)"
            " SELECT x.id, 0, f.id FROM f JOIN p x ON x.n = f.n - 15000"
            " WHERE f.n > 15000 AND f.n <= 27000"
        )
        await run(
            "INSERT INTO message_attachments (message_id, position, file_id)"
            " SELECT x.id, 0, f.id FROM f JOIN m x ON x.n = f.n - 27000"
            " WHERE f.n > 27000 AND f.n <= 31000"
        )
        await run(
            "UPDATE users SET avatar_file_id = f.id FROM f, u"
            " WHERE f.n > 31000 AND f.n <= 32000 AND u.n = f.n - 31000 AND users.id = u.id"
        )
        await run(
            "UPDATE communities SET image_file_id = f.id FROM f, c"
            " WHERE f.n > 32000 AND f.n <= 33000 AND c.n = f.n - 32000 AND communities.id = c.id"
        )
        await run(
            "INSERT INTO ai_conversations (id, user_id, title)"
            " SELECT gen_random_uuid(), a.id, 'Conversa' FROM generate_series(1, 11000) i "
            f"{pick('u', 'a', 'i', users)}"
        )
        await run(
            "INSERT INTO ai_messages (id, conversation_id, user_id, role, content)"
            " SELECT gen_random_uuid(), id, user_id, 'user', 'pergunta' FROM ai_conversations"
        )
        await run(
            "INSERT INTO ai_message_files (message_id, position, file_id)"
            " SELECT x.id, f.n % 1000, f.id FROM f JOIN (SELECT id, row_number() OVER () n FROM"
            " ai_messages) x ON x.n = f.n - 33000 WHERE f.n > 33000 AND f.n <= 34000"
        )
        await run(
            "INSERT INTO recordings (id, user_id, subject_id, title, status, consent_at,"
            " consent_version, retention_days, language, audio_file_id)"
            " SELECT gen_random_uuid(), f.owner_id, x.id, 'Aula', 'ready', now(), 'v1', 30,"
            f" 'pt', f.id FROM f {pick('s', 'x', 'f.n', subjects)}"
            " WHERE f.n > 34000 AND f.n <= 45000"
        )

        # fila: 50 mil terminados e 200 prontos
        await run(
            "INSERT INTO jobs (id, kind, user_id, payload, status, run_after, created_at)"
            " SELECT gen_random_uuid(), 'generation', a.id, '{}'::jsonb,"
            " CASE WHEN i <= 200 THEN 'queued' WHEN i % 10 = 0 THEN 'failed' ELSE 'done' END,"
            f" {ago('i', 30)}, {ago('i', 30)} FROM generate_series(1, 50000) i "
            f"{pick('u', 'a', 'i', users)}"
        )

    async with engine.connect() as conn:
        await (await conn.execution_options(isolation_level="AUTOCOMMIT")).execute(
            text("VACUUM ANALYZE")
        )
    await engine.dispose()


if __name__ == "__main__":
    load_database_url()
    asyncio.run(seed())
    print("Volume para EXPLAIN acrescentado")
