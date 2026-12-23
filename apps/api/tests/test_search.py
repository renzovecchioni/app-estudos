"""Busca da Rede: usuarios, posts, materias, assuntos e questoes (`GET /search`).

A busca nunca devolve o que o usuario nao poderia ver pelas rotas normais, e nada na resposta
(status, corpo, ordem) varia por causa de itens invisiveis.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, text, update

from estudos.core.db import SessionLocal
from estudos.core.ratelimit import reset_all
from estudos.core.text import normalize_search
from estudos.modules.questions.models import Question
from estudos.modules.social.models import Post
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import ADULT, MINOR
from tests.test_follows import make_user as _make_user
from tests.test_posts_create import publish
from tests.test_posts_read import accept, follow, set_post

HIT_KEYS = {"users", "posts", "subjects", "topics", "questions"}
BASE = datetime(2026, 12, 20, 12, tzinfo=UTC)


async def make_user(client, username, visibility="private", birth_date=ADULT) -> dict:
    """`make_user` dos outros testes, com o limite de cadastros (10 por minuto) zerado antes.

    Menor restrito nao consegue pedir perfil nao privado pela API: o estado e forcado direto no
    banco, que e justamente o que o filtro da busca precisa suportar (dado antigo ou migrado).
    """
    reset_all()
    restricted = birth_date is None or birth_date == MINOR
    user = await _make_user(client, username, "private" if restricted else visibility, birth_date)
    if restricted and visibility != "private":
        async with SessionLocal() as s:
            await s.execute(
                update(User)
                .where(User.id == UUID(user["id"]))
                .values(profile_visibility=visibility)
            )
            await s.commit()
    return user


async def search(client, who, q, **params):
    return await client.get("/search", params={"q": q, **params}, headers=auth(who))


async def found(client, who, q, **params) -> dict:
    r = await search(client, who, q, **params)
    assert r.status_code == 200, r.text
    return r.json()


async def usernames(client, who, q) -> list[str]:
    return [u["username"] for u in (await found(client, who, q, type="users"))["users"]]


async def seed_posts(author_id: str, bodies: list[str], **values) -> list[str]:
    """Posts publicos inseridos direto (a rota de publicar tem limite de 6 por minuto)."""
    rows = [
        {
            "id": uuid4(),
            "author_id": UUID(author_id),
            "kind": "text",
            "body": body,
            "visibility": "public",
            "search_text": normalize_search(body),
            "created_at": BASE + timedelta(minutes=i),
            **values,
        }
        for i, body in enumerate(bodies)
    ]
    async with SessionLocal() as s:
        await s.execute(insert(Post), rows)
        await s.commit()
    return [str(r["id"]) for r in rows]


async def make_subject(name: str, owner_id: str | None = None, topics=()) -> dict:
    async with SessionLocal() as s:
        subject = Subject(name=name, owner_id=UUID(owner_id) if owner_id else None)
        s.add(subject)
        await s.flush()
        made = [Topic(subject_id=subject.id, name=t) for t in topics]
        s.add_all(made)
        await s.flush()
        ids = {"subject_id": str(subject.id), "topic_ids": [str(t.id) for t in made]}
        await s.commit()
        return ids


async def make_question(topic_id: str, statement: str, created_by: str | None = None) -> str:
    async with SessionLocal() as s:
        q = Question(
            topic_id=UUID(topic_id),
            statement=statement,
            choices=["alternativa secreta", "outra"],
            correct_answer="alternativa secreta",
            short_solution="gabarito secreto",
            step_solution="passo secreto",
            source="teste-autoral",
            created_by=UUID(created_by) if created_by else None,
        )
        s.add(q)
        await s.commit()
        return str(q.id)


# --- forma da resposta e parametros -----------------------------------------------------------


async def test_all_types_by_default_and_unrequested_types_are_empty(client, ana):
    body = await found(client, ana, "nada")
    assert set(body) == HIT_KEYS and all(body[k] == [] for k in HIT_KEYS)


@pytest.mark.parametrize("kind", ["users", "posts", "subjects", "topics", "questions"])
async def test_type_returns_only_that_type(client, kind):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await seed_posts(bia["id"], ["funcao do segundo grau"])
    ids = await make_subject("Funcao", topics=["Funcao afim"])
    await make_question(ids["topic_ids"][0], "Qual a funcao?")
    await client.patch("/me", json={"display_name": "Funcao Man"}, headers=auth(bia))
    body = await found(client, ana, "funcao", type=kind)
    assert set(body) == HIT_KEYS
    for other in HIT_KEYS - {kind}:
        assert body[other] == []
    assert len(body[kind]) == 1


async def test_invalid_type_is_422(client, ana):
    assert (await search(client, ana, "ab", type="tudo")).status_code == 422


@pytest.mark.parametrize("q", ["a", "%", "_", " a ", "   ", "\u0301\u0301", "x" * 81])
async def test_q_out_of_range_is_422(client, ana, q):
    # Vazio, 1 caractere (inclusive curinga), so espacos/acentos soltos e 81 caracteres.
    assert (await search(client, ana, q)).status_code == 422


async def test_q_missing_is_422(client, ana):
    assert (await client.get("/search", headers=auth(ana))).status_code == 422


async def test_q_is_stripped_before_the_length_check(client, ana):
    assert (await search(client, ana, "  ab  ")).status_code == 200
    assert (await search(client, ana, " " * 40 + "ab" + " " * 40)).status_code == 200
    assert (await search(client, ana, "x" * 80)).status_code == 200


async def test_q_with_nul_is_422_not_500(client, ana):
    assert (await search(client, ana, "ab\x00cd")).status_code == 422


async def test_requires_login(client):
    r = await client.get("/search", params={"q": "ab"})
    assert r.status_code == 401


async def test_search_is_rate_limited(client, ana):
    codes = [(await search(client, ana, "ab")).status_code for _ in range(31)]
    assert codes[:30] == [200] * 30 and codes[30] == 429


async def test_empty_result_is_200_with_empty_lists(client, ana):
    r = await search(client, ana, "zzzzzz")
    assert r.status_code == 200
    assert r.json() == {k: [] for k in ("users", "posts", "subjects", "topics", "questions")}


# --- acento, caixa e curingas -----------------------------------------------------------------


async def test_funcao_finds_funcao_with_accent_in_every_type(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await make_subject("Função e Gráficos", topics=["Função do 2º grau"])
    await make_question(ids["topic_ids"][0], "Dada a FUNÇÃO f(x) = x, calcule f(2).")
    r = await publish(client, bia, body="Resolvi a lista de função")
    assert r.status_code == 201, r.text
    await client.patch("/me", json={"display_name": "Zé Função"}, headers=auth(bia))
    body = await found(client, ana, "FuNcAo")
    assert [s["name"] for s in body["subjects"]] == ["Função e Gráficos"]
    assert [t["name"] for t in body["topics"]] == ["Função do 2º grau"]
    assert len(body["questions"]) == 1
    assert [u["username"] for u in body["users"]] == ["bia"]
    assert [p["id"] for p in body["posts"]] == [r.json()["id"]]


async def test_accent_in_the_query_matches_unaccented_text(client, ana):
    await make_subject("Funcao")
    assert [s["name"] for s in (await found(client, ana, "FUNÇÃO"))["subjects"]] == ["Funcao"]


async def test_spaces_in_the_query_are_collapsed(client, ana):
    await make_subject("Probabilidade condicional")
    body = await found(client, ana, "  probabilidade    condicional ")
    assert [s["name"] for s in body["subjects"]] == ["Probabilidade condicional"]


@pytest.mark.parametrize("q", ["%%", "__", "\\\\", "a_", "%a", "a%", "_a"])
async def test_wildcards_are_plain_text(client, q):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await client.patch("/me", json={"display_name": "abcdef"}, headers=auth(bia))
    await seed_posts(bia["id"], ["abcdef", "a b", "100% certo", "snake_case", "ab\\cd"])
    await make_subject("abcdef", topics=["abcdef"])
    body = await found(client, ana, q)
    assert body["users"] == [] and body["subjects"] == [] and body["topics"] == []
    assert body["posts"] == []


async def test_percent_and_underscore_match_themselves(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await seed_posts(bia["id"], ["100% certo", "100 certo", "snake_case", "snakecase"])
    await make_subject("100% Brasil")
    await make_subject("snake_x")
    await make_subject("snakeyx")
    assert [p["id"] for p in (await found(client, ana, "0% c"))["posts"]] == [ids[0]]
    assert [p["id"] for p in (await found(client, ana, "e_c"))["posts"]] == [ids[2]]
    assert [s["name"] for s in (await found(client, ana, "0% b"))["subjects"]] == ["100% Brasil"]
    assert [s["name"] for s in (await found(client, ana, "ke_x"))["subjects"]] == ["snake_x"]


async def test_backslash_matches_itself(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await seed_posts(bia["id"], ["use a\\b aqui", "use ab aqui"])
    await make_subject("a\\b")
    assert [p["id"] for p in (await found(client, ana, "a\\b"))["posts"]] == [ids[0]]
    assert [s["name"] for s in (await found(client, ana, "a\\b"))["subjects"]] == ["a\\b"]


async def test_sz_and_o_slash_limit_is_documented():
    from estudos.modules.social import search as module

    assert "ß" in (module.__doc__ or "") and "ø" in (module.__doc__ or "")


# --- usuarios ---------------------------------------------------------------------------------


async def test_users_hit_shape(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await client.patch("/me", json={"display_name": "Bia Souza"}, headers=auth(bia))
    body = await found(client, ana, "bia", type="users")
    assert body["users"] == [
        {"username": "bia", "display_name": "Bia Souza", "avatar_file_id": None}
    ]


async def test_users_matches_display_name_without_accent(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await client.patch("/me", json={"display_name": "Beatriz Évora"}, headers=auth(bia))
    assert await usernames(client, ana, "evora") == ["bia"]


async def test_users_exclusion_rules(client):
    viewer = await make_user(client, "viewer", "public")
    await make_user(client, "zeta_ok", "public")
    await make_user(client, "zeta_followers", "followers")
    await make_user(client, "zeta_private", "private")
    await make_user(client, "zeta_minor", "public", birth_date=MINOR)
    # Sem data de nascimento: menor restrito.
    await make_user(client, "zeta_nodate", "public", birth_date=None)
    blocked_by_me = await make_user(client, "zeta_blocked", "public")
    blocker = await make_user(client, "zeta_blocker", "public")
    assert (
        await client.put(f"/blocks/{blocked_by_me['id']}", headers=auth(viewer))
    ).status_code == 204
    assert (await client.put(f"/blocks/{viewer['id']}", headers=auth(blocker))).status_code == 204
    assert await usernames(client, viewer, "zeta") == ["zeta_followers", "zeta_ok"]


async def test_user_who_cleared_the_username_is_not_found_by_display_name(client):
    """Limpar o username mantem o `search_text` do nome: so o filtro de `username` o exclui."""
    viewer = await make_user(client, "viewer", "public")
    cleared = await make_user(client, "zeta_cleared", "public")
    control = await make_user(client, "zeta_control", "public")
    for who in (cleared, control):
        r = await client.patch("/me", json={"display_name": "Zeta Sem Username"}, headers=auth(who))
        assert r.status_code == 200, r.text
    r = await client.patch("/me", json={"username": None}, headers=auth(cleared))
    assert r.status_code == 200 and r.json()["username"] is None, r.text
    # Controle positivo: com username, o mesmo nome casa (e o do `cleared` tambem casaria).
    assert await usernames(client, viewer, "sem username") == ["zeta_control"]
    assert await usernames(client, viewer, "zeta") == ["zeta_control"]


async def test_users_never_includes_self(client):
    ana = await make_user(client, "anabela", "public")
    await make_user(client, "anabeatriz", "public")
    assert await usernames(client, ana, "ana") == ["anabeatriz"]


async def test_users_prefix_of_username_first_then_alphabetical(client):
    viewer = await make_user(client, "viewer", "public")
    for username, name in [
        ("carlos", "Ana Carlos"),
        ("maria", "Mara Luz"),
        ("luz_ana", None),
        ("anaclara", "Zelia"),
        ("anabela", "Abel"),
        ("joana", "Joana"),
    ]:
        u = await make_user(client, username, "public")
        if name:
            await client.patch("/me", json={"display_name": name}, headers=auth(u))
    # Prefixo no username: anabela, anaclara (por username); depois o resto por nome:
    # "Ana Carlos"(carlos), "Joana"(joana), luz_ana (sem nome, usa o username).
    assert await usernames(client, viewer, "ana") == [
        "anabela",
        "anaclara",
        "carlos",
        "joana",
        "luz_ana",
    ]


async def test_users_limit_is_ten(client):
    viewer = await make_user(client, "viewer", "public")
    for i in range(12):
        await make_user(client, f"zeta{i:02d}", "public")
    assert await usernames(client, viewer, "zeta") == [f"zeta{i:02d}" for i in range(10)]


async def test_followers_profile_is_listed_but_its_posts_stay_protected(client):
    viewer = await make_user(client, "viewer", "public")
    owner = await make_user(client, "zeta", "followers")
    await seed_posts(owner["id"], ["segredo do zeta"], visibility="followers")
    body = await found(client, viewer, "zeta")
    assert [u["username"] for u in body["users"]] == ["zeta"]
    assert body["posts"] == []
    await follow(client, viewer, "zeta")  # pendente: continua sem ver
    assert (await found(client, viewer, "segredo"))["posts"] == []
    await accept(client, owner, viewer)
    assert len((await found(client, viewer, "segredo"))["posts"]) == 1


async def test_restricted_minor_searching_sees_adults_and_is_never_found(client):
    minor = await make_user(client, "kid", "private", birth_date=MINOR)
    nodate = await make_user(client, "nodate", "private", birth_date=None)
    adult = await make_user(client, "adulto", "public")
    await make_user(client, "adultof", "followers")
    await make_user(client, "adultop", "private")
    for who in (minor, nodate):
        assert await usernames(client, who, "adult") == ["adulto", "adultof"]
    assert await usernames(client, adult, "kid") == []
    assert await usernames(client, adult, "nodate") == []
    assert minor["username"] not in await usernames(client, nodate, "kid")


async def test_users_avatar_only_when_the_profile_photo_is_readable(client):
    from tests.test_posts_create import upload

    viewer = await make_user(client, "viewer", "public")
    bia = await make_user(client, "bia", "public")
    file_id = await upload(client, bia)
    assert (
        await client.put("/me/avatar", json={"file_id": file_id}, headers=auth(bia))
    ).status_code == 200
    hit = (await found(client, viewer, "bia", type="users"))["users"][0]
    assert hit["avatar_file_id"] == file_id
    # O arquivo e legivel pelo buscador pelas regras de `files`.
    assert (await client.get(f"/files/{file_id}/link", headers=auth(viewer))).status_code == 200


async def test_user_who_turns_private_disappears_from_search(client):
    viewer = await make_user(client, "viewer", "public")
    bia = await make_user(client, "bia", "public")
    assert await usernames(client, viewer, "bia") == ["bia"]
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(bia))
    assert await usernames(client, viewer, "bia") == []


async def test_users_search_text_follows_username_and_display_name_changes(client):
    viewer = await make_user(client, "viewer", "public")
    bia = await make_user(client, "bia", "public")
    await client.patch("/me", json={"display_name": "Bia Pereira"}, headers=auth(bia))
    await client.patch("/me", json={"display_name": "Bia Souza"}, headers=auth(bia))
    assert await usernames(client, viewer, "pereira") == []
    assert await usernames(client, viewer, "souza") == ["bia"]


# --- posts ------------------------------------------------------------------------------------


async def test_posts_hit_is_the_full_post_out(client):
    from tests.test_posts_create import POST_OUT_KEYS

    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    r = await publish(client, bia, body="Dica sobre derivadas")
    body = await found(client, ana, "derivadas", type="posts")
    assert len(body["posts"]) == 1 and set(body["posts"][0]) == POST_OUT_KEYS
    assert body["posts"][0]["id"] == r.json()["id"]
    # O post e o mesmo que a leitura por id devolve a quem busca.
    got = await client.get(f"/posts/{r.json()['id']}", headers=auth(ana))
    assert body["posts"][0] == got.json()


async def test_posts_matches_title_body_and_question_statement(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    a = await publish(client, bia, title="Integrais", body="resumo")
    b = await publish(client, bia, body="Veja integrais por partes")
    c = await publish(
        client,
        bia,
        kind="question",
        body=None,
        question={
            "statement": "Calcule a integral de x",
            "choices": ["1", "2"],
            "correct_index": 0,
        },
    )
    body = await found(client, ana, "integra", type="posts")
    assert {p["id"] for p in body["posts"]} == {x.json()["id"] for x in (a, b, c)}


async def test_posts_order_is_newest_first_with_id_tiebreak(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await seed_posts(bia["id"], ["tema um", "tema dois", "tema tres"])
    same = await seed_posts(bia["id"], ["tema igual", "tema igual"], created_at=BASE)
    got = [p["id"] for p in (await found(client, ana, "tema", type="posts"))["posts"]]
    assert got[:2] == [ids[2], ids[1]]  # os mais novos primeiro
    # Mesmo `created_at` (ids[0] e os dois novos): desempate por id decrescente.
    assert got[2:] == sorted([ids[0], *same], reverse=True)


async def test_posts_only_the_visible_ones(client):
    viewer = await make_user(client, "viewer", "public")
    pub = await make_user(client, "pub", "public")
    fol = await make_user(client, "fol", "followers")
    priv = await make_user(client, "priv", "private")
    minor = await make_user(client, "minor", "private", birth_date=MINOR)
    blocked = await make_user(client, "blocked", "public")
    blocker = await make_user(client, "blocker", "public")
    ok = (await seed_posts(pub["id"], ["alvo publico"]))[0]
    await seed_posts(pub["id"], ["alvo so seguidores"], visibility="followers")
    await seed_posts(fol["id"], ["alvo de perfil followers"], visibility="followers")
    await seed_posts(priv["id"], ["alvo de perfil privado"])
    await seed_posts(minor["id"], ["alvo de menor"])
    hidden = (await seed_posts(pub["id"], ["alvo oculto"]))[0]
    deleted = (await seed_posts(pub["id"], ["alvo apagado"]))[0]
    await set_post(hidden, hidden_at=BASE)
    await set_post(deleted, deleted_at=BASE)
    await seed_posts(blocked["id"], ["alvo de bloqueado"])
    await seed_posts(blocker["id"], ["alvo de quem me bloqueou"])
    await client.put(f"/blocks/{blocked['id']}", headers=auth(viewer))
    await client.put(f"/blocks/{viewer['id']}", headers=auth(blocker))
    body = await found(client, viewer, "alvo", type="posts")
    assert [p["id"] for p in body["posts"]] == [ok]


async def test_posts_own_hidden_post_is_found_but_own_deleted_is_not(client):
    ana = await make_user(client, "ana", "public")
    mine, deleted = await seed_posts(ana["id"], ["meu rascunho", "meu apagado"])
    await set_post(mine, hidden_at=BASE)
    await set_post(deleted, deleted_at=BASE)
    body = await found(client, ana, "meu", type="posts")
    assert [p["id"] for p in body["posts"]] == [mine]
    assert body["posts"][0]["status"] != "visible"


async def test_posts_limit_is_ten(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await seed_posts(bia["id"], [f"serie {i:02d}" for i in range(12)])
    got = [p["id"] for p in (await found(client, ana, "serie", type="posts"))["posts"]]
    assert got == list(reversed(ids))[:10]


async def test_posts_have_no_n_plus_one(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await seed_posts(bia["id"], ["lote 0"])

    async def run():
        r = await search(client, ana, "lote", type="posts")
        assert r.status_code == 200
        return r

    one, r1 = await count_queries(run())
    assert len(r1.json()["posts"]) == 1
    await seed_posts(bia["id"], [f"lote {i}" for i in range(1, 10)])
    ten, r10 = await count_queries(run())
    assert len(r10.json()["posts"]) == 10
    assert ten == one


async def test_posts_query_can_use_the_trigram_index():
    """Com volume (ou sem seq scan), o plano da consulta de posts usa `ix_posts_search_trgm`."""
    async with SessionLocal() as s:
        await s.execute(text("SET LOCAL enable_seqscan = off"))
        plan = "\n".join(
            row[0]
            for row in await s.execute(
                text(
                    "EXPLAIN SELECT id FROM posts WHERE deleted_at IS NULL "
                    "AND search_text ILIKE '%integral%' ESCAPE '\\'"
                )
            )
        )
    assert "ix_posts_search_trgm" in plan, plan


# --- materias, assuntos e questoes -----------------------------------------------------------


async def test_subjects_topics_questions_hit_shapes(client, ana):
    ids = await make_subject("Probabilidade", topics=["Probabilidade condicional"])
    qid = await make_question(ids["topic_ids"][0], "Em uma urna ha bolas.\n\n  Qual a chance?")
    body = await found(client, ana, "probabilidade")
    assert body["subjects"] == [{"id": ids["subject_id"], "name": "Probabilidade"}]
    assert body["topics"] == [
        {
            "id": ids["topic_ids"][0],
            "name": "Probabilidade condicional",
            "subject_id": ids["subject_id"],
            "subject_name": "Probabilidade",
        }
    ]
    q = (await found(client, ana, "urna", type="questions"))["questions"]
    assert q == [
        {
            "id": qid,
            "topic_id": ids["topic_ids"][0],
            "statement_excerpt": "Em uma urna ha bolas. Qual a chance?",
            "subject_name": "Probabilidade",
        }
    ]


async def test_question_excerpt_is_short_single_line_and_hides_the_answer(client, ana):
    ids = await make_subject("Mat", topics=["Algebra"])
    await make_question(ids["topic_ids"][0], "linha\n" + ("palavra  " * 100))
    hit = (await found(client, ana, "linha", type="questions"))["questions"][0]
    assert len(hit["statement_excerpt"]) <= 160
    assert "\n" not in hit["statement_excerpt"] and "  " not in hit["statement_excerpt"]
    assert set(hit) == {"id", "topic_id", "statement_excerpt", "subject_name"}
    raw = (await search(client, ana, "linha", type="questions")).text
    assert "secret" not in raw


async def test_question_search_does_not_look_into_choices_or_solutions(client, ana):
    ids = await make_subject("Mat", topics=["Algebra"])
    await make_question(ids["topic_ids"][0], "Enunciado simples")
    for term in ("alternativa", "gabarito", "passo secreto"):
        assert (await found(client, ana, term, type="questions"))["questions"] == []


async def test_other_users_own_subject_never_appears(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    ids = await make_subject("Segredo da Bia", owner_id=bia["id"], topics=["Assunto segredo"])
    await make_question(ids["topic_ids"][0], "Questao segredo", created_by=bia["id"])
    nothing = await found(client, ana, "segredo")
    assert nothing["subjects"] == [] and nothing["topics"] == [] and nothing["questions"] == []
    mine = await found(client, bia, "segredo")
    assert len(mine["subjects"]) == len(mine["topics"]) == len(mine["questions"]) == 1


async def test_catalog_and_own_subjects_both_appear_for_the_owner(client):
    ana = await make_user(client, "ana", "public")
    await make_subject("Calculo", topics=["Limites"])
    await make_subject("Calculo avancado", owner_id=ana["id"])
    body = await found(client, ana, "calculo", type="subjects")
    assert [s["name"] for s in body["subjects"]] == ["Calculo", "Calculo avancado"]


async def test_subjects_order_prefix_first_then_alphabetical_then_id(client, ana):
    for name in ["Historia da algebra", "Algebra linear", "Algebra", "Zalgebra", "Alfa algebra"]:
        await make_subject(name)
    body = await found(client, ana, "algebra", type="subjects")
    assert [s["name"] for s in body["subjects"]] == [
        "Algebra",
        "Algebra linear",
        "Alfa algebra",
        "Historia da algebra",
        "Zalgebra",
    ]


async def test_topics_order_and_limit(client, ana):
    await make_subject("Mat", topics=[f"Tema {i:02d}" for i in range(12)] + ["Outro tema"])
    names = [t["name"] for t in (await found(client, ana, "tema", type="topics"))["topics"]]
    assert names == [f"Tema {i:02d}" for i in range(10)]


async def test_questions_limit_ten_and_stable_order(client, ana):
    ids = await make_subject("Mat", topics=["Algebra"])
    for _ in range(12):
        await make_question(ids["topic_ids"][0], "Calcule igual")
    first = (await found(client, ana, "calcule", type="questions"))["questions"]
    again = (await found(client, ana, "calcule", type="questions"))["questions"]
    assert len(first) == 10 and first == again
    assert [q["id"] for q in first] == sorted(q["id"] for q in first)


# --- sem oraculo ------------------------------------------------------------------------------


async def test_invisible_items_never_change_the_answer(client):
    """O mesmo buscador, com e sem N itens invisiveis que casam: corpo identico (ordem incl.)."""
    viewer = await make_user(client, "viewer", "public")
    pub = await make_user(client, "pubx", "public")
    await client.patch("/me", json={"display_name": "Termo Publico"}, headers=auth(pub))
    await seed_posts(pub["id"], ["termo visivel um", "termo visivel dois"])
    await make_subject("Termo aberto", topics=["Termo do catalogo"])
    ids = await make_subject("Outra", topics=["Algebra"])
    await make_question(ids["topic_ids"][0], "termo na questao")

    async def snapshot() -> dict:
        out = {}
        for kind in ("all", "users", "posts", "subjects", "topics", "questions"):
            r = await search(client, viewer, "termo", type=kind)
            assert r.status_code == 200
            out[kind] = r.json()
        return out

    before = await snapshot()
    assert all(before["all"][k] for k in HIT_KEYS)

    # Invisiveis: perfil privado, menor, bloqueados, post de seguidores, oculto, apagado,
    # materia/assunto/questao de outro usuario.
    priv = await make_user(client, "termopriv", "private")
    await make_user(client, "termominor", "public", birth_date=MINOR)
    blocked = await make_user(client, "termoblocked", "public")
    blocker = await make_user(client, "termoblocker", "public")
    folw = await make_user(client, "pubfol", "followers")  # nao casa "termo" no nome
    await client.put(f"/blocks/{blocked['id']}", headers=auth(viewer))
    await client.put(f"/blocks/{viewer['id']}", headers=auth(blocker))
    # Os posts do menor ficam de fora: `visible_posts` confia na invariante "menor => perfil
    # privado" (ADR 0005), e o estado forcado acima so existe para o filtro de usuarios.
    for who in (priv, blocked, blocker, folw):
        await seed_posts(who["id"], ["termo invisivel a", "termo invisivel b"])
    await seed_posts(pub["id"], ["termo so seguidores"], visibility="followers")
    hid, dele = await seed_posts(pub["id"], ["termo oculto", "termo apagado"])
    await set_post(hid, hidden_at=BASE)
    await set_post(dele, deleted_at=BASE)
    other = await make_subject("Termo alheio", owner_id=priv["id"], topics=["Termo alheio"])
    await make_question(other["topic_ids"][0], "termo alheio", created_by=priv["id"])

    assert await snapshot() == before


# --- compatibilidade com a busca de materias --------------------------------------------------


async def test_normalize_search_is_shared_with_subject_search():
    from estudos.modules.subjects import service

    assert service.normalize_search is normalize_search
