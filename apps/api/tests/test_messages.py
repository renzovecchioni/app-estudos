"""Mensagens dos canais: enviar, listar, apagar e os arquivos anexados."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update

from estudos.core.db import SessionLocal
from estudos.main import create_app
from estudos.modules.communities import events, members, service
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    Message,
    MessageAttachment,
    MessageMention,
    MessageReaction,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.profiles.models import Block
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users.models import User
from tests.community_routes import route_id
from tests.conftest import auth
from tests.message_routes import MESSAGE_ROUTES
from tests.queries import count_queries
from tests.test_channels import crew, geral, new_channel
from tests.test_communities import (
    WHEN,
    _fill,
    created,
    ids,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import (
    ban,
    become_minor,
    leave,
    remove,
    users,
    wait_until_blocked,
)
from tests.test_files import PDF
from tests.test_follows import ADULT, MINOR, make_user
from tests.test_posts_create import publish, upload

CHANNEL_NOT_FOUND = {"detail": "Canal nao encontrado"}
MESSAGE_NOT_FOUND = {"detail": "Mensagem nao encontrada"}
FILE_NOT_FOUND = {"detail": "Arquivo nao encontrado"}
OUT_FIELDS = {
    "id", "channel_id", "author", "body", "created_at", "attachments", "reply_to", "question",
    "mentions", "mentions_me", "reactions", "my_reactions", "status",
}  # fmt: skip


async def send(client, who, chid, body=None, **fields):
    if body is not None:
        fields["body"] = body
    return await client.post(f"/channels/{chid}/messages", json=fields, headers=auth(who))


async def sent(client, who, chid, body=None, **fields) -> dict:
    r = await send(client, who, chid, body, **fields)
    assert r.status_code == 200, r.text
    return r.json()


async def page(client, who, chid, cursor=None):
    params = {"cursor": cursor} if cursor is not None else {}
    return await client.get(f"/channels/{chid}/messages", params=params, headers=auth(who))


async def listed(client, who, chid) -> list[dict]:
    r = await page(client, who, chid)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def erase(client, who, mid):
    return await client.delete(f"/messages/{mid}", headers=auth(who))


async def link(client, who, file_id):
    return await client.get(f"/files/{file_id}/link", headers=auth(who))


async def pdf(client, who) -> str:
    return await upload(client, who, PDF, "aula.pdf", "application/pdf")


async def block(a, b) -> None:
    async with SessionLocal() as s:
        s.add(Block(blocker_id=UUID(a["id"]), blocked_id=UUID(b["id"])))
        await s.commit()


async def change_message(mid, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(update(Message).where(Message.id == UUID(mid)).values(**values))
        await s.commit()


async def row(mid) -> Message:
    async with SessionLocal() as s:
        return await s.get(Message, UUID(mid))


async def total(model=Message) -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(model))


async def seed_messages(chid, author, n, **fields) -> list[str]:
    """Grava `n` mensagens direto no banco, da mais antiga a mais nova. Devolve os ids."""
    fields.setdefault("body", "semente")
    start = fields.pop("created_at", None)
    rows = [
        {
            "id": uuid4(),
            "channel_id": UUID(str(chid)),
            "author_id": UUID(author["id"]),
            "created_at": start or WHEN + timedelta(minutes=i),
            **fields,
        }
        for i in range(n)
    ]
    async with SessionLocal() as s:
        await s.execute(insert(Message), rows)
        await s.commit()
    return [str(r["id"]) for r in rows]


async def room(client, **fields):
    """Comunidade de `ana` com moderador e dois membros, e o canal `Geral`."""
    cid, ana, mod, bia, caio = await crew(client, **fields)
    return cid, await geral(client, ana, cid), ana, mod, bia, caio


@pytest.fixture
def notified(monkeypatch):
    calls = []

    async def record(session, channel_id):
        # Na mesma transacao da escrita: a mensagem ainda nao foi confirmada.
        assert session.in_transaction()
        calls.append(str(channel_id))

    monkeypatch.setattr(events, "message", record)
    return calls


# --- enviar -----------------------------------------------------------------------------------


async def test_send_text(client, notified):
    cid, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "  Alguem fez a <b>lista</b>? <script>alert(1)</script>\n ")
    assert set(m) == OUT_FIELDS
    assert m == {
        "id": m["id"],
        "channel_id": chid,
        "author": {
            "id": bia["id"],
            "username": "bia",
            "display_name": None,
            "avatar_file_id": None,
        },
        "body": "Alguem fez a <b>lista</b>? <script>alert(1)</script>",
        "created_at": m["created_at"],
        "attachments": [],
        "reply_to": None,
        "question": None,
        "mentions": [],
        "mentions_me": False,
        "reactions": {},
        "my_reactions": [],
        "status": "ok",
    }
    assert notified == [chid]
    r = await page(client, ana, chid)
    assert r.json() == {"items": [m], "next_cursor": None}
    assert "example.com" not in r.text and ADULT not in r.text


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"body": None},
        {"body": " \n\t "},
        {"body": "", "attachment_file_ids": []},
        {"body": "x" * 2001},
        {"body": "a\x00b"},
        {"body": "a\x1b[31mb"},
        {"body": "oi", "attachment_file_ids": [str(uuid4()) for _ in range(5)]},
        {"body": "oi", "attachment_file_ids": ["x"]},
        {"body": "oi", "reply_to_id": "x"},
        {"body": "oi", "question_id": "x"},
        {"body": "oi", "author_id": str(uuid4())},
    ],
)
async def test_invalid_message_is_422(client, body):
    _, chid, _, _, bia, _ = await room(client)
    r = await client.post(f"/channels/{chid}/messages", json=body, headers=auth(bia))
    assert r.status_code == 422, r.text
    file_id = await pdf(client, bia)
    r = await send(client, bia, chid, attachment_file_ids=[file_id, file_id])
    assert r.status_code == 422
    assert await total() == 0


async def test_body_limit_is_inclusive_and_counted_after_strip(client):
    _, chid, _, _, bia, _ = await room(client)
    assert len((await sent(client, bia, chid, "  " + "x" * 2000 + "  "))["body"]) == 2000


async def test_attachments_keep_the_order_and_need_no_body(client):
    _, chid, ana, _, bia, _ = await room(client)
    files = [await pdf(client, bia), await upload(client, bia), await pdf(client, bia)]
    files.append(await upload(client, bia))
    m = await sent(client, bia, chid, attachment_file_ids=files)
    assert m["body"] is None
    assert m["attachments"] == [
        {"file_id": files[0], "mime": "application/pdf", "position": 0},
        {"file_id": files[1], "mime": "image/png", "position": 1},
        {"file_id": files[2], "mime": "application/pdf", "position": 2},
        {"file_id": files[3], "mime": "image/png", "position": 3},
    ]
    assert (await listed(client, ana, chid)) == [m]


async def test_attachment_must_be_mine_and_unused(client):
    _, chid, _, _, bia, caio = await room(client)
    theirs = await pdf(client, caio)
    for wrong in (theirs, str(uuid4())):
        r = await send(client, bia, chid, "oi", attachment_file_ids=[await pdf(client, bia), wrong])
        assert r.status_code == 404 and r.json() == FILE_NOT_FOUND
    used = await pdf(client, bia)
    await sent(client, bia, chid, attachment_file_ids=[used])
    assert (await send(client, bia, chid, attachment_file_ids=[used])).status_code == 409
    # Usado em outro lugar do app, ou por uma mensagem ja apagada, tambem conta.
    photo = await upload(client, bia)
    r = await client.put("/me/avatar", json={"file_id": photo}, headers=auth(bia))
    assert r.status_code == 200
    assert (await send(client, bia, chid, attachment_file_ids=[photo])).status_code == 409
    assert await total() == 1
    await client.patch("/me", json={"profile_visibility": "public"}, headers=auth(bia))
    assert (await publish(client, bia, attachment_file_ids=[used])).status_code == 409


async def test_reply(client):
    cid, chid, ana, _, bia, caio = await room(client)
    first = await sent(client, ana, chid, "z" * 200)
    m = await sent(client, bia, chid, "concordo", reply_to_id=first["id"])
    assert m["reply_to"] == {"id": first["id"], "author_username": "ana", "excerpt": "z" * 120}
    empty = await sent(client, ana, chid, attachment_file_ids=[await pdf(client, ana)])
    m2 = await sent(client, bia, chid, "vi", reply_to_id=empty["id"])
    assert m2["reply_to"] == {"id": empty["id"], "author_username": "ana", "excerpt": None}
    assert [i["reply_to"] for i in await listed(client, caio, chid)] == [
        m2["reply_to"],
        None,
        m["reply_to"],
        None,
    ]
    assert (await erase(client, ana, first["id"])).status_code == 204
    assert (await listed(client, caio, chid))[-1]["reply_to"] == {"unavailable": True}


async def test_reply_target_must_be_readable_and_in_the_same_channel(client):
    cid, chid, ana, mod, bia, caio = await room(client)
    other = await new_channel(client, ana, cid, "Outro")
    secret = await new_channel(client, ana, cid, "Secreto", inside=[caio])
    elsewhere = await sent(client, bia, other, "aqui")
    unreadable = await sent(client, caio, secret, "segredo")
    gone = await sent(client, bia, chid, "apagada")
    await erase(client, bia, gone["id"])
    hidden = await sent(client, caio, chid, "oculta")
    await change_message(hidden["id"], hidden_at=WHEN)
    blocked = await sent(client, mod, chid, "bloqueado")
    await block(mod, bia)
    for target in (elsewhere, unreadable, gone, hidden, blocked, {"id": str(uuid4())}):
        r = await send(client, bia, chid, "oi", reply_to_id=target["id"])
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND


async def test_catalog_question_without_the_answer(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    qid = catalog["question_ids"][0]
    m = await sent(client, bia, chid, question_id=qid)
    assert m["question"] == {
        "id": qid,
        "statement": "Questao 0",
        "subject_name": "Probabilidade",
    }
    r = await page(client, ana, chid)
    assert r.json()["items"][0]["question"] == m["question"]
    assert "Resposta curta" not in r.text and "Passo a passo" not in r.text


async def test_question_outside_the_catalog_is_404(client):
    _, chid, _, _, bia, caio = await room(client)
    async with SessionLocal() as s:
        qids = [uuid4()]
        for owner in (bia, caio):  # nem a propria: os outros nao poderiam abri-la
            subject = Subject(name="Minha", owner_id=UUID(owner["id"]))
            s.add(subject)
            await s.flush()
            topic = Topic(subject_id=subject.id, name="T")
            s.add(topic)
            await s.flush()
            question = Question(
                topic_id=topic.id, statement="S", choices=["A", "B"], correct_answer="A",
                short_solution="x", source="propria", created_by=UUID(owner["id"]),
            )  # fmt: skip
            s.add(question)
            await s.flush()
            qids.append(question.id)
        await s.commit()
    for qid in qids:
        r = await send(client, bia, chid, "oi", question_id=str(qid))
        assert r.status_code == 404 and r.json() == {"detail": "Questao nao encontrada"}


# --- mencoes ----------------------------------------------------------------------------------


async def test_mentions_only_reach_who_reads_the_channel(client):
    cid, ana, mod, bia, caio = await crew(client)
    duda, eva, fabi = await users(client, "duda", "eva", "fabi")
    await set_member(cid, eva, status="pending")
    await set_member(cid, fabi, status="banned")
    secret = await new_channel(client, mod, cid, "Secreto", inside=[bia])
    text = "@bia @Bia, (@ana) @mod @caio @duda @eva @fabi @ninguem x@bia.com @an @bía"
    m = await sent(client, mod, secret, text)
    # `ana` le por ser admin; `caio` e membro, mas nao le este canal.
    assert m["mentions"] == [
        {"user_id": who["id"], "username": who["username"]} for who in (ana, bia, mod)
    ]
    assert m["body"] == text and m["mentions_me"] is True
    chid = await geral(client, ana, cid)
    m = await sent(client, mod, chid, "@caio, viu?")
    assert [x["username"] for x in m["mentions"]] == ["caio"]
    assert m["mentions_me"] is False
    for who, me in ((caio, True), (bia, False), (duda, False)):
        assert [i["mentions_me"] for i in await listed(client, who, chid)] == [me]


@pytest.mark.parametrize("text", ["oi x@bia.com", "@biazinha", "@ bia", "@@bia_", "bia"])
async def test_what_is_not_a_mention(client, text):
    _, chid, _, _, _, caio = await room(client)
    assert (await sent(client, caio, chid, text))["mentions"] == []


async def test_at_most_ten_mentions(client):
    cid, chid, ana, *_ = await room(client)
    names = [f"pessoa{i:02}" for i in range(12)]
    async with SessionLocal() as s:
        rows = [
            {
                "id": uuid4(),
                "email": f"{n}@x.com",
                "password_hash": "x",
                "username": n,
                "birth_date": datetime(2000, 1, 1).date(),
            }
            for n in names
        ]
        await s.execute(insert(User), rows)
        await s.commit()
    for r in rows:
        await set_member(cid, {"id": str(r["id"])})
    # Nomes que nao existem nao ocupam lugar; repetidos contam uma vez.
    text = " ".join(f"@nada{i}" for i in range(20)) + " @pessoa00" * 3
    m = await sent(client, ana, chid, text + " " + " ".join(f"@{n}" for n in names))
    assert [x["username"] for x in m["mentions"]] == names[:10]
    assert await total(MessageMention) == 10


async def test_mentions_do_not_reveal_blocks_nor_who_left(client):
    cid, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, ana, chid, "@bia @caio")
    assert len(m["mentions"]) == 2
    await block(bia, mod)
    # Para o bloqueado, `bia` e igual a quem nao e membro: ao enviar e ao ler.
    assert (await sent(client, mod, chid, "@bia @caio"))["mentions"] == [
        {"user_id": caio["id"], "username": "caio"}
    ]
    assert [x["username"] for x in (await listed(client, mod, chid))[-1]["mentions"]] == ["caio"]
    assert (await leave(client, caio, cid)).status_code == 200
    assert [x["username"] for x in (await listed(client, ana, chid))[-1]["mentions"]] == ["bia"]


# --- quem escreve -----------------------------------------------------------------------------


async def test_visitor_reads_the_preview_but_does_not_write(client):
    cid, chid, ana, *_ = await room(client, join_policy="approval")
    duda, eva = await users(client, "duda", "eva")
    await set_member(cid, eva, status="pending")
    m = await sent(client, ana, chid, "oi")
    for who in (duda, eva):  # o pedido pendente de publica le a previa como qualquer visitante
        assert await listed(client, who, chid) == [m]
        assert (await send(client, who, chid, "oi")).status_code == 403
    assert await total() == 1


async def test_member_without_username_writes_only_in_private(client):
    for visibility, status in (("public", 403), ("private", 200)):
        ana = await make_user(client, f"ana_{visibility}")
        who = await make_user(client, None)
        c = await created(client, ana, visibility=visibility)
        await set_member(c["id"], who)
        chid = await geral(client, ana, c["id"])
        assert (await page(client, who, chid)).status_code == 200
        assert (await send(client, who, chid, "oi")).status_code == status


async def test_minor_sends_everything_but_images(client, catalog):
    cid, chid, ana, *_ = await room(client, visibility="private")
    minor = await make_user(client, "leo", birth_date=MINOR)
    no_date = await make_user(client, "lia", birth_date=None)
    first = await sent(client, ana, chid, "oi")
    for who in (minor, no_date):
        await set_member(cid, who)
        await sent(
            client, who, chid, "duvida", reply_to_id=first["id"],
            question_id=catalog["question_ids"][0], attachment_file_ids=[await pdf(client, who)],
        )  # fmt: skip
        image, document = await upload(client, who), await pdf(client, who)
        r = await send(client, who, chid, "foto", attachment_file_ids=[document, image])
        assert r.status_code == 403, r.text
    # Imagem de outra pessoa: o mesmo 404 de sempre, sem dizer que ela existe.
    r = await send(client, minor, chid, attachment_file_ids=[await upload(client, ana)])
    assert r.status_code == 404
    assert await total() == 3
    assert len(await listed(client, ana, chid)) == 3


async def test_message_is_rate_limited(client):
    _, chid, _, _, bia, _ = await room(client)
    codes = [(await send(client, bia, chid, "oi")).status_code for _ in range(31)]
    assert codes == [200] * 30 + [429]


async def test_daily_limit_counts_every_channel_and_the_deleted_ones(client):
    cid, chid, ana, _, bia, caio = await room(client)
    other = await new_channel(client, ana, cid, "Outro")
    now = datetime.now(UTC)
    await seed_messages(chid, bia, 5, created_at=now - timedelta(hours=25))  # ja nao contam
    await seed_messages(chid, bia, 400, created_at=now - timedelta(hours=23))
    await seed_messages(other, bia, 99, created_at=now - timedelta(hours=1), deleted_at=now)
    await sent(client, bia, chid, "500a")
    r = await send(client, bia, chid, "501a")
    assert r.status_code == 429, r.text
    await sent(client, caio, chid, "o teto e por pessoa")


# --- listar -----------------------------------------------------------------------------------


@pytest.mark.parametrize("same_instant", [False, True])
async def test_pagination_never_repeats_nor_skips(client, same_instant):
    _, chid, ana, _, bia, _ = await room(client)
    seeded = await seed_messages(chid, bia, 61, **({"created_at": WHEN} if same_instant else {}))
    expected = sorted(seeded, key=UUID, reverse=True) if same_instant else seeded[::-1]
    seen, sizes, cursor = [], [], None
    while True:
        r = await page(client, ana, chid, cursor)
        assert r.status_code == 200, r.text
        sizes.append(len(r.json()["items"]))
        seen += ids(r.json()["items"])
        cursor = r.json()["next_cursor"]
        if cursor is None:
            break
        await sent(client, bia, chid, "chegou durante a leitura")  # nao desloca as paginas
    assert sizes == [30, 30, 1] and seen == expected


async def test_exactly_one_page_has_no_cursor_and_bad_cursor_is_422(client):
    _, chid, ana, *_ = await room(client)
    await seed_messages(chid, ana, 30)
    assert (await page(client, ana, chid)).json()["next_cursor"] is None
    for wrong in ("lixo", "", "x" * 201):
        assert (await page(client, ana, chid, wrong)).status_code == 422


async def test_unreadable_messages_do_not_take_a_place_in_the_page(client):
    _, chid, ana, _, bia, caio = await room(client)
    kept = await seed_messages(chid, bia, 30)
    await seed_messages(chid, caio, 40, created_at=datetime.now(UTC), hidden_at=WHEN)
    assert ids(await listed(client, ana, chid)) == kept[::-1]


async def fill_everything(chid, author, reader, catalog, n: int) -> None:
    """`n` mensagens, cada uma com anexo, reacoes, mencao, resposta e questao."""
    mids = await seed_messages(chid, author, n, question_id=UUID(catalog["question_ids"][0]))
    a, r = UUID(author["id"]), UUID(reader["id"])
    async with SessionLocal() as s:
        files = [
            File(owner_id=a, storage_key=str(uuid4()), mime="image/png", size_bytes=1, sha256="x")
            for _ in mids
        ]
        s.add_all(files)
        await s.flush()
        for i, (mid, f) in enumerate(zip(mids, files, strict=True)):
            m = UUID(mid)
            s.add(MessageAttachment(message_id=m, position=0, file_id=f.id))
            s.add(MessageMention(message_id=m, user_id=r))
            s.add_all(MessageReaction(message_id=m, user_id=u, code="like") for u in (a, r))
            if i:
                await s.execute(
                    update(Message).where(Message.id == m).values(reply_to_id=UUID(mids[i - 1]))
                )
        await s.commit()


async def test_listing_has_no_n_plus_one(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    await fill_everything(chid, bia, ana, catalog, 5)
    few, r5 = await count_queries(page(client, ana, chid))
    await fill_everything(chid, bia, ana, catalog, 45)
    many, r50 = await count_queries(page(client, ana, chid))
    assert len(r5.json()["items"]) == 5 and len(r50.json()["items"]) == 30
    assert few == many
    top = r50.json()["items"][0]
    assert top["attachments"] and top["question"] and top["reply_to"]["author_username"] == "bia"
    assert top["mentions_me"] is True and top["reactions"] == {"like": 2}


async def test_reactions_are_counted(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, ana, chid, "oi")
    async with SessionLocal() as s:
        for who, code in ((ana, "think"), (bia, "like"), (caio, "like"), (bia, "party")):
            s.add(MessageReaction(message_id=UUID(m["id"]), user_id=UUID(who["id"]), code=code))
        await s.commit()
    for who, my in ((bia, ["like", "party"]), (ana, ["think"]), (mod, [])):
        [item] = await listed(client, who, chid)
        assert item["reactions"] == {"like": 2, "party": 1, "think": 1}
        assert item["my_reactions"] == my


async def test_author_photo_follows_the_profile_rules(client):
    _, chid, ana, _, bia, caio = await room(client)
    photo = await upload(client, bia)
    assert (
        await client.put("/me/avatar", json={"file_id": photo}, headers=auth(bia))
    ).status_code == 200
    await sent(client, bia, chid, "oi")

    async def seen(who):
        return (await listed(client, who, chid))[0]["author"]["avatar_file_id"]

    assert (await seen(bia), await seen(caio)) == (photo, None)
    await client.patch("/me", json={"profile_visibility": "public"}, headers=auth(bia))
    assert await seen(caio) == photo


async def test_block_hides_messages_both_ways(client):
    _, chid, ana, _, bia, caio = await room(client)
    from_bia = await sent(client, bia, chid, "da bia")
    from_caio = await sent(client, caio, chid, "do caio", reply_to_id=from_bia["id"])
    from_ana = await sent(client, ana, chid, "da ana", reply_to_id=from_caio["id"])
    await block(bia, caio)
    assert ids(await listed(client, bia, chid)) == [from_ana["id"], from_bia["id"]]
    assert ids(await listed(client, caio, chid)) == [from_ana["id"], from_caio["id"]]
    assert len(await listed(client, ana, chid)) == 3
    assert (await listed(client, bia, chid))[0]["reply_to"] == {"unavailable": True}
    assert (await listed(client, caio, chid))[1]["reply_to"] == {"unavailable": True}
    assert "da bia" not in (await page(client, caio, chid)).text


async def test_hidden_message_is_under_review_only_for_its_author(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "denunciada")
    await sent(client, ana, chid, "resposta", reply_to_id=m["id"])
    await change_message(m["id"], hidden_at=WHEN)
    mine = await listed(client, bia, chid)
    assert [i["status"] for i in mine] == ["ok", "em_analise"]
    assert mine[1]["body"] == "denunciada" and mine[0]["reply_to"]["id"] == m["id"]
    for who in (ana, mod):
        [only] = await listed(client, who, chid)
        assert only["reply_to"] == {"unavailable": True}
    assert (await erase(client, caio, m["id"])).json() == MESSAGE_NOT_FOUND


@pytest.mark.parametrize("birth_date", [MINOR, None])
async def test_messages_of_who_became_minor(client, birth_date):
    """Somem para os outros em publica e ficam em privada."""
    ana, bia = await users(client, "ana", "bia")
    rooms = {}
    for visibility in ("public", "private"):
        c = await created(client, ana, visibility=visibility)
        await set_member(c["id"], bia)
        rooms[visibility] = await geral(client, ana, c["id"])
        file_id = await pdf(client, bia)
        m = await sent(client, bia, rooms[visibility], "oi", attachment_file_ids=[file_id])
        rooms[visibility + "_m"], rooms[visibility + "_f"] = m, file_id
    await become_minor(client, bia, birth_date)
    assert await listed(client, ana, rooms["public"]) == []
    assert (await link(client, ana, rooms["public_f"])).status_code == 404
    assert (await page(client, bia, rooms["public"])).json() == CHANNEL_NOT_FOUND
    assert await listed(client, ana, rooms["private"]) == [rooms["private_m"]]
    assert (await link(client, ana, rooms["private_f"])).status_code == 200


# --- apagar -----------------------------------------------------------------------------------


async def test_author_deletes_own_and_the_body_is_cleared(client, notified):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "apague-me")
    notified.clear()
    r = await erase(client, bia, m["id"])
    assert r.status_code == 204 and r.content == b""
    saved = await row(m["id"])
    assert saved.body is None and saved.deleted_at and saved.deleted_by is None
    assert notified == [chid]
    for who in (ana, bia):
        assert await listed(client, who, chid) == []
        assert (await erase(client, who, m["id"])).json() == MESSAGE_NOT_FOUND


@pytest.mark.parametrize("who", ["mod", "ana"])
async def test_moderation_deletes_and_keeps_the_proof(client, notified, who):
    _, chid, ana, mod, bia, _ = await room(client)
    actor = {"mod": mod, "ana": ana}[who]
    m = await sent(client, bia, chid, "ofensa")
    notified.clear()
    assert (await erase(client, actor, m["id"])).status_code == 204
    saved = await row(m["id"])
    assert saved.body == "ofensa" and saved.deleted_by == UUID(actor["id"])
    assert notified == [chid]
    assert await listed(client, bia, chid) == []
    # A autora nao consegue destruir a prova depois.
    assert (await erase(client, bia, m["id"])).status_code == 404
    assert (await row(m["id"])).body == "ofensa"


async def test_member_and_visitor_cannot_delete_from_others(client):
    cid, ana, mod, bia, caio = await crew(client)
    duda = await make_user(client, "duda")
    chid = await geral(client, ana, cid)
    secret = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    visible = await sent(client, bia, chid, "oi")
    private = await sent(client, bia, secret, "oi")
    for who in (caio, duda):
        assert (await erase(client, who, visible["id"])).status_code == 403
    for who in (caio, duda, mod):  # o moderador de fora nao le o canal privado
        r = await erase(client, who, private["id"])
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    # Quem deixou a comunidade ainda le a previa e apaga o que e seu.
    assert (await leave(client, bia, cid)).status_code == 200
    assert (await erase(client, bia, visible["id"])).status_code == 204


async def make_unreadable(why, mid, author, *viewers) -> None:
    """A mensagem deixa de ser legivel para `viewers`, que continuam lendo o canal."""
    if why == "hidden":
        await change_message(mid, hidden_at=WHEN)
    elif why == "author_minor":
        async with SessionLocal() as s:
            (await s.get(User, UUID(author["id"]))).birth_date = None
            await s.commit()
    else:
        for v in viewers:
            await (block(author, v) if why == "blocked_by_author" else block(v, author))


UNREADABLE = ["hidden", "blocked_by_author", "blocked_author", "author_minor"]


@pytest.mark.parametrize("why", UNREADABLE)
@pytest.mark.parametrize("who", ["mod", "ana"])
async def test_moderation_deletes_what_it_cannot_read(client, notified, why, who):
    """Bloquear a moderacao, por exemplo, nao protege a mensagem dela."""
    _, chid, ana, mod, bia, caio = await room(client)
    actor = {"mod": mod, "ana": ana}[who]
    m = await sent(client, bia, chid, "ofensa")
    notified.clear()
    await make_unreadable(why, m["id"], bia, ana, mod, caio)
    assert await listed(client, actor, chid) == []
    r = await erase(client, caio, m["id"])  # membro comum: nada indica que ela existe
    assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    r = await erase(client, actor, m["id"])
    assert r.status_code == 204 and r.content == b""
    saved = await row(m["id"])
    assert saved.body == "ofensa" and saved.deleted_by == UUID(actor["id"])
    assert notified == [chid]
    assert (await erase(client, actor, m["id"])).json() == MESSAGE_NOT_FOUND  # ja apagada


@pytest.mark.parametrize("why", [None, "hidden", "blocked_by_author"])
async def test_moderation_only_reaches_channels_it_reads(client, why):
    cid, ana, mod, bia, _ = await crew(client)
    foreign = await make_user(client, "duda")  # admin de outra comunidade
    await created(client, foreign, name="Outra turma")
    secret = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    m = await sent(client, bia, secret, "oi")
    if why:
        await make_unreadable(why, m["id"], bia, mod, foreign)
    for who in (mod, foreign):
        for mid in (m["id"], str(uuid4())):
            r = await erase(client, who, mid)
            assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert (await row(m["id"])).deleted_at is None


async def test_foreign_moderator_on_a_hidden_message_of_a_public_channel(client):
    """Le o canal pela previa, mas o papel de outra comunidade nao vale aqui."""
    _, chid, _, _, bia, _ = await room(client)
    foreign = await make_user(client, "duda")
    await created(client, foreign, name="Outra turma")
    m = await sent(client, bia, chid, "oi")
    assert (await erase(client, foreign, m["id"])).status_code == 403
    await change_message(m["id"], hidden_at=WHEN)
    assert (await erase(client, foreign, m["id"])).json() == MESSAGE_NOT_FOUND


async def test_author_deleting_under_review_keeps_the_proof_out_of_sight(client, notified):
    _, chid, ana, mod, bia, _ = await room(client)
    file_id = await pdf(client, bia)
    m = await sent(client, bia, chid, "ofensa", attachment_file_ids=[file_id])
    await sent(client, bia, chid, "resposta", reply_to_id=m["id"])
    await change_message(m["id"], hidden_at=WHEN)
    notified.clear()
    r = await erase(client, bia, m["id"])
    assert r.status_code == 204 and r.content == b""
    saved = await row(m["id"])
    assert saved.deleted_at and saved.body == "ofensa" and saved.deleted_by is None
    assert notified == [chid]
    for who in (ana, mod, bia):
        r = await page(client, who, chid)
        assert "ofensa" not in r.text
        [only] = r.json()["items"]
        assert only["reply_to"] == {"unavailable": True}
        r = await send(client, who, chid, "oi", reply_to_id=m["id"])
        assert r.status_code == 404 and "ofensa" not in r.text
        r = await erase(client, who, m["id"])
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    for who in (ana, mod):
        assert (await link(client, who, file_id)).json() == FILE_NOT_FOUND
    assert (await row(m["id"])).body == "ofensa"


async def test_message_hidden_while_the_author_deletes_keeps_the_proof(client):
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    async with SessionLocal() as s:
        await s.execute(update(Message).where(Message.id == UUID(m["id"])).values(hidden_at=WHEN))
        task = asyncio.create_task(erase(client, bia, m["id"]))
        await wait_until_blocked()
        await s.commit()
    assert (await task).status_code == 204
    saved = await row(m["id"])
    assert saved.deleted_at and saved.body == "ofensa"


# --- arquivos ---------------------------------------------------------------------------------


async def test_attachment_is_read_by_who_reads_the_message(client):
    cid, chid, ana, mod, bia, caio = await room(client, visibility="private")
    file_id = await pdf(client, bia)
    m = await sent(client, bia, chid, attachment_file_ids=[file_id])
    for who in (ana, mod, bia, caio):
        r = await link(client, who, file_id)
        assert r.status_code == 200, r.text
        assert (await client.get(r.json()["path"])).content == PDF
    assert (await remove(client, ana, cid, caio)).status_code == 200
    assert (await ban(client, ana, cid, mod)).status_code == 200
    for who in (caio, mod):
        assert (await link(client, who, file_id)).json() == FILE_NOT_FOUND
    await change_message(m["id"], hidden_at=WHEN)
    assert (await link(client, ana, file_id)).status_code == 404
    await change_message(m["id"], hidden_at=None)
    assert (await link(client, ana, file_id)).status_code == 200
    assert (await erase(client, bia, m["id"])).status_code == 204
    assert (await link(client, ana, file_id)).status_code == 404
    assert (await link(client, bia, file_id)).status_code == 200  # o arquivo e dela


@pytest.mark.parametrize("deleted", [False, True])
async def test_file_in_a_message_cannot_be_deleted(client, deleted):
    _, chid, _, _, bia, _ = await room(client)
    file_id = await pdf(client, bia)
    m = await sent(client, bia, chid, attachment_file_ids=[file_id])
    if deleted:
        assert (await erase(client, bia, m["id"])).status_code == 204
    # O 409 vem de `in_use`, antes do commit: a FK adiada so falharia nele.
    async with SessionLocal() as s:
        used = await s.scalar(select(File.id).where(File.id == UUID(file_id), in_use()))
    assert str(used) == file_id
    r = await client.delete(f"/files/{file_id}", headers=auth(bia))
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}
    assert (await link(client, bia, file_id)).status_code == 200


async def test_deleting_the_author_removes_messages_and_files(client):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "@ana", attachment_file_ids=[await pdf(client, bia)])
    await sent(client, ana, chid, "resposta", reply_to_id=m["id"])
    async with SessionLocal() as s:
        await s.delete(await s.get(User, UUID(bia["id"])))
        await s.commit()
    [only] = await listed(client, ana, chid)
    assert only["body"] == "resposta" and only["reply_to"] is None
    assert await total(MessageAttachment) == 0


# --- concorrencia -----------------------------------------------------------------------------


async def test_same_file_in_two_simultaneous_messages(client, slow_commit):  # noqa: F811
    _, chid, _, _, bia, _ = await room(client)
    file_id = await pdf(client, bia)
    results = await asyncio.gather(
        *[send(client, bia, chid, attachment_file_ids=[file_id]) for _ in range(2)]
    )
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    assert await total() == await total(MessageAttachment) == 1


@pytest.mark.parametrize("delete_first", [True, False])
async def test_file_deleted_while_being_sent(client, slow_commit, delete_first):  # noqa: F811
    _, chid, _, _, bia, _ = await room(client)
    file_id = await pdf(client, bia)
    jobs = [
        client.delete(f"/files/{file_id}", headers=auth(bia)),
        send(client, bia, chid, attachment_file_ids=[file_id]),
    ]
    results = await asyncio.gather(*(jobs if delete_first else jobs[::-1]))
    gone, message = results if delete_first else results[::-1]
    assert (gone.status_code, message.status_code) in ((204, 404), (409, 200))
    assert await total() == await total(MessageAttachment) == (message.status_code == 200)


@pytest.mark.parametrize("visibility,status", [("public", 403), ("private", 404)])
async def test_sending_while_being_removed(client, visibility, status):
    """Depois de a remocao valer, nenhuma mensagem da pessoa entra."""
    cid, chid, ana, _, bia, _ = await room(client, visibility=visibility)
    async with SessionLocal() as s:
        actor = await s.get(User, UUID(ana["id"]))
        await members.remove_member(s, actor, UUID(cid), UUID(bia["id"]))
        task = asyncio.create_task(send(client, bia, chid, "ultima"))
        await wait_until_blocked()
        await s.commit()
    assert (await task).status_code == status
    assert await total() == 0


async def test_mentioning_who_is_becoming_minor_does_not_deadlock(client):
    """`PATCH /me` com `username` novo segura a linha do usuario e ainda vai travar os admins."""

    _, chid, ana, _, bia, _ = await room(client)
    async with SessionLocal() as s:
        await service.lock_user_communities(s, UUID(bia["id"]))
        user = await s.get(User, UUID(bia["id"]))
        user.username, user.birth_date = "bia2", datetime(2015, 1, 1).date()
        await s.flush()
        task = asyncio.create_task(send(client, ana, chid, "@bia oi"))
        await wait_until_blocked()
        await members.leave_public_communities(s, user)
        await s.commit()
    r = await task
    assert r.status_code == 200, r.text
    assert r.json()["mentions"] == []


async def test_author_and_moderator_deleting_together_keep_the_proof(client):
    """O moderador apagou primeiro: a autora, que esperava a trava, nao limpa o corpo."""
    from estudos.modules.communities import messages

    _, chid, _, mod, bia, _ = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    async with SessionLocal() as s:
        await messages.delete_message(s, await s.get(User, UUID(mod["id"])), UUID(m["id"]))
        task = asyncio.create_task(erase(client, bia, m["id"]))
        await wait_until_blocked()
        await s.commit()
    assert (await task).json() == MESSAGE_NOT_FOUND
    saved = await row(m["id"])
    assert saved.body == "ofensa" and saved.deleted_by == UUID(mod["id"])


# --- matriz de rotas --------------------------------------------------------------------------

# cenario -> (comunidade, canal, vinculo do visitante, papel gravado, esta no canal)
# Nos quatro ultimos o visitante e membro comum: a moderacao apaga o que nao le (testado acima).
SCENARIOS = {
    "private_community_outsider": ("private", "public", None, None, False),
    "private_community_pending": ("private", "public", "pending", "admin", True),
    "private_community_banned": ("private", "public", "banned", "admin", True),
    "public_banned": ("public", "public", "banned", "admin", True),
    "public_minor_admin": ("public", "public", "active", "admin", True),
    "public_without_username": ("public", "public", None, None, False),
    "private_channel_visitor": ("public", "private", None, None, False),
    "private_channel_moderator_outside": ("public", "private", "active", "moderator", False),
    "community_deleted": ("public", "public", "active", "admin", True),
    "channel_deleted": ("public", "public", "active", "admin", True),
    "message_deleted": ("public", "public", "active", "admin", True),
    "message_hidden": ("public", "public", "active", "member", True),
    "blocked_by_author": ("public", "public", "active", "member", True),
    "blocked_author": ("private", "public", "active", "member", True),
    "author_became_minor": ("public", "public", "active", "member", True),
}


@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("route", MESSAGE_ROUTES, ids=route_id)
async def test_every_message_route_returns_404_when_not_readable(client, route, scenario):
    visibility, channel_visibility, status, role, is_inside = SCENARIOS[scenario]
    ana, caio = await users(client, "ana", "caio")
    viewer = await make_user(
        client,
        None if scenario == "public_without_username" else "bia",
        birth_date=MINOR if scenario == "public_minor_admin" else ADULT,
    )
    c = await created(client, ana, visibility=visibility)
    await set_member(c["id"], caio)
    if status:
        await set_member(c["id"], viewer, status=status, role=role)
    chid = await new_channel(
        client, ana, c["id"], inside=[caio] if channel_visibility == "private" else None
    )
    file_id = await pdf(client, caio)
    m = await sent(client, caio, chid, "oi", attachment_file_ids=[file_id])
    async with SessionLocal() as s:
        if is_inside:
            s.add(ChannelMember(channel_id=UUID(chid), user_id=UUID(viewer["id"])))
        if scenario == "community_deleted":
            (await s.get(Community, UUID(c["id"]))).deleted_at = WHEN
        elif scenario == "channel_deleted":
            (await s.get(Channel, UUID(chid))).deleted_at = WHEN
        elif scenario == "message_deleted":
            (await s.get(Message, UUID(m["id"]))).deleted_at = WHEN
        elif scenario == "message_hidden":
            (await s.get(Message, UUID(m["id"]))).hidden_at = WHEN
        elif scenario == "author_became_minor":
            (await s.get(User, UUID(caio["id"]))).birth_date = None
        await s.commit()
    if scenario == "blocked_by_author":
        await block(caio, viewer)
    elif scenario == "blocked_author":
        await block(viewer, caio)

    method, path, body = route
    real = {"message_id": m["id"], "attachment_id": file_id, "code": "like"}
    for values in (real, {**{key: uuid4() for key in real}, "code": "like"}):
        r = await client.request(
            method, path.format(**values), json=_fill(body, **values), headers=auth(viewer)
        )
        expected = FILE_NOT_FOUND if "{attachment_id}" in path else MESSAGE_NOT_FOUND
        assert r.status_code == 404 and r.json() == expected, r.text


def test_message_route_matrix_is_complete():
    paths = create_app().openapi()["paths"]
    declared = {
        (method.upper(), path)
        for path, methods in paths.items()
        if "{message_id}" in path
        for method in methods
    }
    assert declared and declared == {(m, p) for m, p, _ in MESSAGE_ROUTES if "{message_id}" in p}


async def test_attachment_content_needs_a_link_for_that_file(client):
    """Sem link assinado (que so `/link` emite, a quem le) o conteudo e 401 para todos."""
    _, chid, ana, _, bia, _ = await room(client)
    first, second = await pdf(client, bia), await pdf(client, bia)
    await sent(client, bia, chid, attachment_file_ids=[first, second])
    path = (await link(client, ana, first)).json()["path"]
    assert (await client.get(path)).status_code == 200
    for wrong in (
        f"/files/{first}/content",
        path.replace(first, second),
        f"/files/{uuid4()}/content",
    ):
        assert (await client.get(wrong, headers=auth(ana))).status_code == 401
