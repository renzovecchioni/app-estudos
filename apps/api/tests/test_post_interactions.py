"""Apoio, salvos e resposta de questao em post (Fase 4, Task 9)."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.attempts.models import Attempt
from estudos.modules.mistakes.models import Mistake
from estudos.modules.reviews.models import Review
from estudos.modules.social.models import Post, PostAnswer, PostSupport, SavedPost
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import QUESTION, publish
from tests.test_posts_read import accept, add_rows, follow, get_post, seed_rich_posts, set_post

NOW = datetime(2026, 12, 21, 12, tzinfo=UTC)
ANSWER_KEYS = {"is_correct", "correct_index", "explanation"}


async def support(client, who, post_id, method="PUT"):
    return await client.request(method, f"/posts/{post_id}/support", headers=auth(who))


async def save(client, who, post_id, method="PUT"):
    return await client.request(method, f"/posts/{post_id}/saved", headers=auth(who))


async def answer(client, who, post_id, choice_index=1):
    return await client.post(
        f"/posts/{post_id}/answer", json={"choice_index": choice_index}, headers=auth(who)
    )


async def saved_page(client, who, cursor=None):
    params = {"cursor": cursor} if cursor else {}
    return await client.get("/saved-posts", params=params, headers=auth(who))


async def question_post(client, author, **fields) -> str:
    r = await publish(client, author, kind="question", question=QUESTION, **fields)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def text_post(client, author, **fields) -> str:
    r = await publish(client, author, **fields)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def count(model, **where) -> int:
    async with SessionLocal() as s:
        query = select(func.count()).select_from(model)
        for column, value in where.items():
            query = query.where(getattr(model, column) == value)
        return await s.scalar(query)


async def bulk_posts(author_id: str, n: int, prefix: str = "x") -> list[str]:
    """`n` posts publicos inseridos direto (publicar pela API esbarra nos limites)."""
    async with SessionLocal() as s:
        posts = [
            Post(author_id=UUID(author_id), kind="text", body=f"{prefix}{i}", visibility="public")
            for i in range(n)
        ]
        s.add_all(posts)
        await s.commit()
        return [str(p.id) for p in posts]


def saved_rows(user_id: str, post_ids: list[str], created: list[datetime]) -> list[dict]:
    return [
        {"user_id": UUID(user_id), "post_id": UUID(pid), "created_at": at}
        for pid, at in zip(post_ids, created, strict=True)
    ]


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre inserir e confirmar: sem o ON CONFLICT, as duas gravariam."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


# --- apoio ----------------------------------------------------------------------------------


async def test_support_and_remove(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    r = await support(client, bia, post_id)
    assert r.status_code == 204 and r.content == b""
    seen = (await get_post(client, bia, post_id)).json()
    assert seen["support_count"] == 1 and seen["supported_by_me"] is True
    # Para quem nao apoiou, so a contagem muda.
    other = (await get_post(client, ana, post_id)).json()
    assert other["support_count"] == 1 and other["supported_by_me"] is False
    assert (await support(client, bia, post_id, "DELETE")).status_code == 204
    gone = (await get_post(client, bia, post_id)).json()
    assert gone["support_count"] == 0 and gone["supported_by_me"] is False


async def test_support_twice_counts_once_and_removing_twice_is_ok(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await support(client, bia, post_id)).status_code == 204
    assert (await support(client, bia, post_id)).status_code == 204
    assert await count(PostSupport, post_id=UUID(post_id)) == 1
    assert (await support(client, bia, post_id, "DELETE")).status_code == 204
    assert (await support(client, bia, post_id, "DELETE")).status_code == 204
    assert await count(PostSupport, post_id=UUID(post_id)) == 0


async def test_removing_a_support_never_given_is_204(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await support(client, bia, post_id, "DELETE")).status_code == 204


async def test_concurrent_supports_count_once(client, slow_commit):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    results = await asyncio.gather(*[support(client, bia, post_id) for _ in range(4)])
    assert [r.status_code for r in results] == [204] * 4, [r.text for r in results]
    assert await count(PostSupport, post_id=UUID(post_id)) == 1
    assert (await get_post(client, bia, post_id)).json()["support_count"] == 1


async def test_supports_from_different_users_add_up_and_author_may_support(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    cris = await make_user(client, "cris")
    post_id = await text_post(client, ana)
    for who in (ana, bia, cris):
        assert (await support(client, who, post_id)).status_code == 204
    assert (await get_post(client, cris, post_id)).json()["support_count"] == 3


async def test_support_needs_login(client):
    assert (await client.put(f"/posts/{uuid4()}/support")).status_code == 401
    assert (await client.delete(f"/posts/{uuid4()}/support")).status_code == 401


async def test_support_with_a_bad_id_is_422(client):
    bia = await make_user(client, "bia")
    assert (await client.put("/posts/nao-e-uuid/support", headers=auth(bia))).status_code == 422


async def test_removing_support_of_a_post_that_became_invisible_is_404(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await support(client, bia, post_id)).status_code == 204
    await set_post(post_id, deleted_at=NOW)
    r = await support(client, bia, post_id, "DELETE")
    assert r.status_code == 404
    assert await count(PostSupport, post_id=UUID(post_id)) == 1  # nada foi mexido


# --- salvos ---------------------------------------------------------------------------------


async def test_save_list_and_remove(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await saved_page(client, bia)).json() == {
        "items": [],
        "next_cursor": None,
        "next_page": None,
    }
    r = await save(client, bia, post_id)
    assert r.status_code == 204 and r.content == b""
    assert (await get_post(client, bia, post_id)).json()["saved_by_me"] is True
    # A marca e so de quem salvou.
    assert (await get_post(client, ana, post_id)).json()["saved_by_me"] is False
    page = (await saved_page(client, bia)).json()
    assert [p["id"] for p in page["items"]] == [post_id]
    assert page["items"][0]["saved_by_me"] is True and page["next_cursor"] is None
    assert (await saved_page(client, ana)).json()["items"] == []
    assert (await save(client, bia, post_id, "DELETE")).status_code == 204
    assert (await saved_page(client, bia)).json()["items"] == []
    assert (await get_post(client, bia, post_id)).json()["saved_by_me"] is False


async def test_save_twice_and_remove_twice_are_204(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await save(client, bia, post_id)).status_code == 204
    assert (await save(client, bia, post_id)).status_code == 204
    assert await count(SavedPost, post_id=UUID(post_id)) == 1
    assert (await save(client, bia, post_id, "DELETE")).status_code == 204
    assert (await save(client, bia, post_id, "DELETE")).status_code == 204
    assert await count(SavedPost, post_id=UUID(post_id)) == 0


async def test_concurrent_saves_store_one(client, slow_commit):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    results = await asyncio.gather(*[save(client, bia, post_id) for _ in range(4)])
    assert [r.status_code for r in results] == [204] * 4, [r.text for r in results]
    assert await count(SavedPost, post_id=UUID(post_id)) == 1


async def test_saved_posts_are_ordered_by_when_they_were_saved(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    old = await text_post(client, ana, body="velho")
    new = await text_post(client, ana, body="novo")
    # Salvo primeiro o mais NOVO: a ordem da lista e a do salvamento, nao a da publicacao.
    await add_rows(
        SavedPost,
        [
            {"user_id": UUID(bia["id"]), "post_id": UUID(new), "created_at": NOW},
            {
                "user_id": UUID(bia["id"]),
                "post_id": UUID(old),
                "created_at": NOW + timedelta(hours=1),
            },
        ],
    )
    page = (await saved_page(client, bia)).json()
    assert [p["id"] for p in page["items"]] == [old, new]


async def test_saved_posts_paginate_by_cursor_twenty_per_page(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    ids = await bulk_posts(ana["id"], 25)
    await add_rows(
        SavedPost, saved_rows(bia["id"], ids, [NOW + timedelta(minutes=i) for i in range(25)])
    )
    first = (await saved_page(client, bia)).json()
    assert len(first["items"]) == 20 and first["next_cursor"] and first["next_page"] is None
    second = (await saved_page(client, bia, first["next_cursor"])).json()
    assert len(second["items"]) == 5 and second["next_cursor"] is None
    seen = [p["id"] for p in first["items"]] + [p["id"] for p in second["items"]]
    assert seen == list(reversed(ids))  # mais recentemente salvo primeiro, sem repetir


async def test_saved_posts_cursor_breaks_ties_by_post_id(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    ids = await bulk_posts(ana["id"], 25)
    await add_rows(SavedPost, saved_rows(bia["id"], ids, [NOW] * 25))  # tudo no mesmo instante
    first = (await saved_page(client, bia)).json()
    second = (await saved_page(client, bia, first["next_cursor"])).json()
    seen = [p["id"] for p in first["items"]] + [p["id"] for p in second["items"]]
    assert len(seen) == 25 and set(seen) == set(ids)  # nada some nem se repete
    assert seen == sorted(ids, reverse=True)


async def test_invalid_cursor_is_422(client):
    bia = await make_user(client, "bia")
    assert (await saved_page(client, bia, "lixo")).status_code == 422


async def test_saved_post_that_became_invisible_disappears_without_error(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    keep = await text_post(client, ana, body="fica")
    gone = await text_post(client, ana, body="some")
    for pid in (keep, gone):
        assert (await save(client, bia, pid)).status_code == 204
    r = await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
    assert r.status_code == 200
    r = await saved_page(client, bia)
    assert r.status_code == 200 and r.json()["items"] == []
    # Volta a ser visivel: a marca nunca foi perdida.
    r = await client.patch("/me", json={"profile_visibility": "public"}, headers=auth(ana))
    assert r.status_code == 200
    assert {p["id"] for p in (await saved_page(client, bia)).json()["items"]} == {keep, gone}


@pytest.mark.parametrize("cause", ["deleted", "hidden", "blocked"])
async def test_saved_post_hidden_by_any_cause_disappears(client, cause):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    assert (await save(client, bia, post_id)).status_code == 204
    if cause == "deleted":
        assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    elif cause == "hidden":
        await set_post(post_id, hidden_at=NOW)
    else:
        assert (await client.put(f"/blocks/{bia['id']}", headers=auth(ana))).status_code == 204
    r = await saved_page(client, bia)
    assert r.status_code == 200 and r.json()["items"] == []


async def test_invisible_saved_posts_do_not_take_a_page_slot(client):
    ana = await make_user(client, "ana", "public")
    cris = await make_user(client, "cris", "public")
    bia = await make_user(client, "bia")
    # 30 salvos de cris (os mais recentes) ficam invisiveis; 21 de ana continuam visiveis.
    visible = await bulk_posts(ana["id"], 21, "v")
    hidden = await bulk_posts(cris["id"], 30, "h")
    await add_rows(
        SavedPost,
        saved_rows(bia["id"], visible, [NOW + timedelta(seconds=i) for i in range(21)])
        + saved_rows(bia["id"], hidden, [NOW + timedelta(hours=1, seconds=i) for i in range(30)]),
    )
    assert (await client.put(f"/blocks/{bia['id']}", headers=auth(cris))).status_code == 204
    first = (await saved_page(client, bia)).json()
    assert len(first["items"]) == 20 and first["next_cursor"]  # pagina cheia, sem buracos
    second = (await saved_page(client, bia, first["next_cursor"])).json()
    assert len(second["items"]) == 1 and second["next_cursor"] is None
    seen = [p["id"] for p in first["items"]] + [p["id"] for p in second["items"]]
    assert seen == list(reversed(visible))


async def test_saved_page_has_the_post_shape_and_never_leaks_the_answer(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    assert (await save(client, bia, post_id)).status_code == 204
    item = (await saved_page(client, bia)).json()["items"][0]
    assert item["question"]["correct_index"] is None and item["question"]["explanation"] is None
    assert "Divida" not in (await saved_page(client, bia)).text


async def test_saved_posts_need_login(client):
    assert (await client.get("/saved-posts")).status_code == 401


async def test_save_is_rate_limited_to_30_per_minute(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    codes = [(await save(client, bia, post_id)).status_code for _ in range(31)]
    assert codes[:30] == [204] * 30 and codes[30] == 429
    # So o PUT tem limite: desfazer e ler continuam livres.
    assert (await save(client, bia, post_id, "DELETE")).status_code == 204
    assert (await saved_page(client, bia)).status_code == 200


async def test_support_has_no_rate_limit(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    codes = {(await support(client, bia, post_id)).status_code for _ in range(35)}
    assert codes == {204}


async def test_saved_posts_have_no_n_plus_one(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await follow(client, bia, "ana")
    await seed_rich_posts(ana["id"], 5, bia["id"])
    total_5, r = await count_queries(saved_page(client, bia))
    assert r.status_code == 200 and len(r.json()["items"]) == 5
    await seed_rich_posts(ana["id"], 15, bia["id"], offset=5)
    total_20, r = await count_queries(saved_page(client, bia))
    assert r.status_code == 200 and len(r.json()["items"]) == 20
    print(f"consultas (saved-posts): {total_5} (5 posts), {total_20} (20 posts)")
    assert total_20 <= 8, total_20
    assert total_20 == total_5


# --- resposta de questao --------------------------------------------------------------------


async def test_correct_answer(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    r = await answer(client, bia, post_id, 1)
    assert r.status_code == 200, r.text
    assert r.json() == {
        "is_correct": True,
        "correct_index": 1,
        "explanation": QUESTION["explanation"],
    }
    assert set(r.json()) == ANSWER_KEYS


async def test_wrong_answer_reveals_the_key(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    r = await answer(client, bia, post_id, 2)
    assert r.status_code == 200, r.text
    assert r.json() == {
        "is_correct": False,
        "correct_index": 1,
        "explanation": QUESTION["explanation"],
    }


async def test_answer_without_explanation_returns_null(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    q = {"statement": "E?", "choices": ["a", "b"], "correct_index": 0}
    post_id = (await publish(client, ana, kind="question", question=q)).json()["id"]
    r = await answer(client, bia, post_id, 1)
    assert r.json() == {"is_correct": False, "correct_index": 0, "explanation": None}


async def test_question_view_reveals_the_key_after_answering(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    cris = await make_user(client, "cris")
    post_id = await question_post(client, ana)
    before = (await get_post(client, bia, post_id)).json()["question"]
    assert before["correct_index"] is None and before["explanation"] is None
    assert (await answer(client, bia, post_id, 2)).status_code == 200
    after = (await get_post(client, bia, post_id)).json()
    assert after["question"]["my_answer_index"] == 2
    assert after["question"]["correct_index"] == 1
    assert after["question"]["explanation"] == QUESTION["explanation"]
    assert after["answer_count"] == 1
    # A resposta de um nao revela o gabarito para outro.
    other = (await get_post(client, cris, post_id)).json()["question"]
    assert other["my_answer_index"] is None and other["correct_index"] is None


async def test_second_answer_returns_first(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    first = await answer(client, bia, post_id, 2)  # errada
    assert first.json()["is_correct"] is False
    second = await answer(client, bia, post_id, 1)  # a certa: nao vale
    assert second.status_code == 200
    assert second.json() == first.json()
    async with SessionLocal() as s:
        row = await s.get(PostAnswer, (UUID(bia["id"]), UUID(post_id)))
        assert row.choice_index == 2
    seen = (await get_post(client, bia, post_id)).json()
    assert seen["question"]["my_answer_index"] == 2 and seen["answer_count"] == 1


async def test_invalid_index_is_422_even_after_answering(client):
    # A faixa e validada antes de olhar a resposta anterior: indice invalido e sempre 422.
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    assert (await answer(client, bia, post_id, 2)).status_code == 200
    assert (await answer(client, bia, post_id, 9)).status_code == 422


async def test_concurrent_answers_store_one(client, slow_commit):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    # Respostas DIFERENTES ao mesmo tempo: uma so e gravada e todas recebem o mesmo resultado.
    results = await asyncio.gather(*[answer(client, bia, post_id, i) for i in (0, 1, 2)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    assert len({r.text for r in results}) == 1
    async with SessionLocal() as s:
        rows = list(await s.scalars(select(PostAnswer).where(PostAnswer.post_id == UUID(post_id))))
    assert len(rows) == 1
    assert results[0].json()["is_correct"] is (rows[0].choice_index == 1)
    assert (await get_post(client, bia, post_id)).json()["question"]["my_answer_index"] == (
        rows[0].choice_index
    )


async def test_answer_does_not_touch_attempts_mistakes_or_activity(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    tables = (Attempt, Mistake, Review, ActivityDay)
    before = [await count(t) for t in tables]
    assert (await answer(client, bia, post_id, 2)).status_code == 200  # errada
    assert (await answer(client, bia, post_id, 1)).status_code == 200  # repetida
    other = await question_post(client, ana)
    assert (await answer(client, bia, other, 1)).status_code == 200  # certa
    assert [await count(t) for t in tables] == before == [0, 0, 0, 0]


async def test_open_question_cannot_be_answered(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    q = {"statement": "Explique o teorema de Bayes"}
    post_id = (await publish(client, ana, kind="question", question=q)).json()["id"]
    r = await answer(client, bia, post_id, 0)
    assert r.status_code == 422, r.text
    assert await count(PostAnswer) == 0


@pytest.mark.parametrize("kind", ["text", "doubt", "summary", "material"])
async def test_non_question_post_cannot_be_answered(client, kind):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana, kind=kind)).json()["id"]
    assert (await answer(client, bia, post_id, 0)).status_code == 422
    assert await count(PostAnswer) == 0


async def test_achievement_post_cannot_be_answered(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await text_post(client, ana)
    await set_post(post_id, kind="achievement", achievement={"type": "streak", "value": 3})
    assert (await answer(client, bia, post_id, 0)).status_code == 422


@pytest.mark.parametrize("index", [3, 9, -1, 100000])
async def test_choice_index_out_of_range_is_422(client, index):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)  # 3 alternativas: 0..2
    r = await answer(client, bia, post_id, index)
    assert r.status_code == 422, r.text
    assert await count(PostAnswer) == 0


@pytest.mark.parametrize(
    "body",
    [
        {"choice_index": 1.5},
        {"choice_index": "1"},
        {"choice_index": None},
        {"choice_index": True},
        {},
        {"choice_index": 1, "x": 1},
        None,
    ],
)
async def test_choice_index_must_be_an_integer(client, body):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    r = await client.post(f"/posts/{post_id}/answer", json=body, headers=auth(bia))
    assert r.status_code == 422, r.text
    assert await count(PostAnswer) == 0


async def test_author_may_answer_but_is_not_counted(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    r = await answer(client, ana, post_id, 2)
    assert r.status_code == 200 and r.json()["is_correct"] is False
    assert await count(PostAnswer, post_id=UUID(post_id)) == 1  # gravada: o autor ve a sua marca
    mine = (await get_post(client, ana, post_id)).json()
    assert mine["question"]["my_answer_index"] == 2
    assert mine["answer_count"] == 0
    assert (await get_post(client, bia, post_id)).json()["answer_count"] == 0
    assert (await answer(client, bia, post_id, 1)).status_code == 200
    assert (await get_post(client, bia, post_id)).json()["answer_count"] == 1
    assert (await get_post(client, ana, post_id)).json()["answer_count"] == 1


async def test_answer_needs_login(client):
    r = await client.post(f"/posts/{uuid4()}/answer", json={"choice_index": 0})
    assert r.status_code == 401


async def test_answer_is_rate_limited_to_60_per_minute(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana)
    codes = [(await answer(client, bia, post_id, 1)).status_code for _ in range(61)]
    assert codes[:60] == [200] * 60 and codes[60] == 429


# --- menor restrito pode interagir com o que le --------------------------------------------


async def test_restricted_minor_can_support_save_and_answer_a_public_post(client):
    ana = await make_user(client, "ana", "public")
    kid = await make_user(client, "kid", birth_date=MINOR)
    post_id = await question_post(client, ana)
    assert (await support(client, kid, post_id)).status_code == 204
    assert (await save(client, kid, post_id)).status_code == 204
    r = await answer(client, kid, post_id, 1)
    assert r.status_code == 200 and r.json()["is_correct"] is True
    seen = (await get_post(client, kid, post_id)).json()
    assert seen["supported_by_me"] and seen["saved_by_me"]
    assert [p["id"] for p in (await saved_page(client, kid)).json()["items"]] == [post_id]
    assert (await support(client, kid, post_id, "DELETE")).status_code == 204
    assert (await save(client, kid, post_id, "DELETE")).status_code == 204


async def test_restricted_minor_without_birth_date_can_interact_too(client):
    ana = await make_user(client, "ana", "public")
    nodate = await make_user(client, "semdata", birth_date=None)
    post_id = await question_post(client, ana)
    assert (await support(client, nodate, post_id)).status_code == 204
    assert (await save(client, nodate, post_id)).status_code == 204
    assert (await answer(client, nodate, post_id, 0)).status_code == 200


async def test_followers_post_stays_404_for_a_restricted_minor(client):
    ana = await make_user(client, "ana", "public")
    kid = await make_user(client, "kid", birth_date=MINOR)
    post_id = await question_post(client, ana, visibility="followers")
    assert (await support(client, kid, post_id)).status_code == 404
    assert (await save(client, kid, post_id)).status_code == 404
    assert (await answer(client, kid, post_id, 1)).status_code == 404
    # Mesmo com um seguimento antigo que sobrou no banco: o menor nao participa da rede.
    # (seguir e barrado pela API; aqui so confirmamos que nada foi gravado.)
    assert await count(PostSupport) == await count(SavedPost) == await count(PostAnswer) == 0


async def test_follower_can_interact_with_a_followers_post(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana, visibility="followers")
    assert (await support(client, bia, post_id)).status_code == 404
    await follow(client, bia, "ana")
    assert (await support(client, bia, post_id)).status_code == 204
    assert (await save(client, bia, post_id)).status_code == 204
    assert (await answer(client, bia, post_id, 1)).status_code == 200


async def test_pending_follower_still_gets_404(client):
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia")
    post_id = await question_post(client, ana, visibility="followers")
    assert await follow(client, bia, "ana") == "pending"
    assert (await support(client, bia, post_id)).status_code == 404
    await accept(client, ana, bia)
    assert (await support(client, bia, post_id)).status_code == 204


async def test_hidden_post_keeps_interactions_for_the_author_only(client):
    ana = await make_user(client, "ana", "public")
    post_id = await question_post(client, ana)
    await set_post(post_id, hidden_at=NOW)
    assert (await support(client, ana, post_id)).status_code == 204
    assert (await save(client, ana, post_id)).status_code == 204
