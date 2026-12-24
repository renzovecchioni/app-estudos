"""Canais: listar, criar, editar, apagar, membros de canal privado e perda de acesso."""

import asyncio
from datetime import date
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update

from estudos.core.db import SessionLocal
from estudos.main import create_app
from estudos.modules.communities import events, members, service
from estudos.modules.communities.models import Channel, ChannelMember, Community
from estudos.modules.profiles.models import Block
from estudos.modules.users.models import User
from tests.channel_routes import CHANNEL_ROUTES
from tests.community_routes import route_id
from tests.conftest import auth
from tests.test_communities import (
    NOT_FOUND,
    WHEN,
    created,
    detail,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import (
    ban,
    fill_members,
    leave,
    remove,
    set_role,
    users,
    wait_until_blocked,
)
from tests.test_follows import MINOR, make_user

CHANNEL_NOT_FOUND = {"detail": "Canal nao encontrado"}
MEMBER_NOT_FOUND = {"detail": "Membro nao encontrado"}


async def create_channel(client, who, cid, name="Avisos", visibility="public", **fields):
    body = {"name": name, "visibility": visibility, **fields}
    return await client.post(f"/communities/{cid}/channels", json=body, headers=auth(who))


async def new_channel(client, who, cid, name="Avisos", inside=None, **fields) -> str:
    """Cria (privado se `inside` for uma lista de pessoas) e devolve o id."""
    if inside is not None:
        fields |= {"visibility": "private", "member_ids": [p["id"] for p in inside]}
    r = await create_channel(client, who, cid, name, **fields)
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def listing(client, who, cid) -> list[str]:
    r = await client.get(f"/communities/{cid}/channels", headers=auth(who))
    assert r.status_code == 200, r.text
    return [c["name"] for c in r.json()]


async def geral(client, who, cid) -> str:
    r = await client.get(f"/communities/{cid}/channels", headers=auth(who))
    return next(c["id"] for c in r.json() if c["name"] == "Geral")


async def patch(client, who, chid, **body):
    return await client.patch(f"/channels/{chid}", json=body, headers=auth(who))


async def delete(client, who, chid):
    return await client.delete(f"/channels/{chid}", headers=auth(who))


async def people(client, who, chid):
    return await client.get(f"/channels/{chid}/members", headers=auth(who))


async def add(client, who, chid, target):
    return await client.put(f"/channels/{chid}/members/{target['id']}", headers=auth(who))


async def drop(client, who, chid, target):
    return await client.delete(f"/channels/{chid}/members/{target['id']}", headers=auth(who))


async def inside(chid) -> set[str]:
    """Quem esta gravado em `channel_members`."""
    async with SessionLocal() as s:
        found = await s.scalars(
            select(ChannelMember.user_id).where(ChannelMember.channel_id == UUID(chid))
        )
        return {str(u) for u in found}


async def seed_channels(cid, n: int, **fields) -> None:
    async with SessionLocal() as s:
        await s.execute(
            insert(Channel),
            [
                {
                    "community_id": UUID(cid),
                    "name": f"c{i}",
                    "name_key": f"c{i}",
                    "visibility": "public",
                    **fields,
                }
                for i in range(n)
            ],
        )
        await s.commit()


async def crew(client, **fields):
    """Comunidade de `ana` com um moderador e dois membros."""
    ana, mod, bia, caio = await users(client, "ana", "mod", "bia", "caio")
    c = await created(client, ana, **fields)
    await set_member(c["id"], mod, role="moderator")
    await set_member(c["id"], bia)
    await set_member(c["id"], caio)
    return c["id"], ana, mod, bia, caio


@pytest.fixture
def revoked(monkeypatch):
    calls = []

    async def record(session, user_id, channel_id):
        calls.append((str(user_id), str(channel_id)))

    monkeypatch.setattr(events, "revoke", record)
    return calls


# --- quem le ----------------------------------------------------------------------------------


@pytest.mark.parametrize("visibility", ["public", "private"])
async def test_who_reads_each_channel(client, visibility):
    cid, ana, mod, bia, caio = await crew(client, visibility=visibility)
    duda = await make_user(client, "duda")
    secret = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    assert await listing(client, ana, cid) == ["Geral", "Secreto"]
    assert await listing(client, bia, cid) == ["Geral", "Secreto"]
    assert await listing(client, mod, cid) == ["Geral"]  # moderador fora do canal
    assert await listing(client, caio, cid) == ["Geral"]
    for who, status in ((ana, 200), (bia, 200), (mod, 404), (caio, 404), (duda, 404)):
        assert (await people(client, who, secret)).status_code == status
    r = await client.get(f"/communities/{cid}/channels", headers=auth(duda))
    if visibility == "public":  # previa: so os publicos
        assert [c["name"] for c in r.json()] == ["Geral"]
        assert set(r.json()[0]) == {"id", "name", "topic", "visibility"}
    else:
        assert r.status_code == 404 and r.json() == NOT_FOUND


async def test_list_puts_geral_first_then_oldest(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    b, a = [await new_channel(client, ana, c["id"], n) for n in ("B", "A")]
    assert await listing(client, ana, c["id"]) == ["Geral", "B", "A"]
    assert (await delete(client, ana, await geral(client, ana, c["id"]))).status_code == 204
    await new_channel(client, ana, c["id"], "geral")
    assert await listing(client, ana, c["id"]) == ["geral", "B", "A"]
    names = [x["name"] for x in (await detail(client, ana, c["id"])).json()["channels"]]
    assert names == ["geral", "B", "A"]


# --- criar ------------------------------------------------------------------------------------


async def test_create_by_role(client):
    cid, ana, mod, bia, _ = await crew(client)
    duda = await make_user(client, "duda")
    r = await create_channel(client, mod, cid, "  Avisos  ", topic=" <b>Provas</b> ")
    assert r.status_code == 200, r.text
    assert r.json() == {
        "id": r.json()["id"],
        "name": "Avisos",
        "topic": "<b>Provas</b>",
        "visibility": "public",
    }
    for who in (bia, duda):  # membro e quem so ve a previa
        r = await create_channel(client, who, cid, "Outro")
        assert r.status_code == 403, r.text
    assert await listing(client, ana, cid) == ["Geral", "Avisos"]


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 41},
        {"name": "a\nb"},
        {"name": "a\x00b"},
        {"name": "\u0301"},  # so um acento: chave vazia
        {"name": "\ufdfa" * 3},  # a chave normalizada passa do tamanho da coluna
        {"name": None},
        {"name": "Ok", "topic": "x" * 201},
        {"name": "Ok", "visibility": "secret"},
        {"name": "Ok", "visibility": "private"},  # privado sem a lista
        {"name": "Ok", "visibility": "private", "member_ids": ["x"]},
        {"name": "Ok", "visibility": "private", "member_ids": [str(uuid4())] * 501},
        {"name": "Ok", "visibility": "public", "member_ids": []},
        {"name": "Ok", "created_by": str(uuid4())},
    ],
)
async def test_create_invalid_is_422(client, body):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    r = await client.post(
        f"/communities/{c['id']}/channels",
        json={"visibility": "public", **body},
        headers=auth(ana),
    )
    assert r.status_code == 422, r.text


async def test_size_limits_are_inclusive(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    await new_channel(client, ana, c["id"], "x")
    await new_channel(client, ana, c["id"], "y" * 40, topic="t" * 200)


async def test_duplicate_name_ignores_accent_case_and_spaces(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    other = await created(client, ana, name="Outra turma")
    first = await new_channel(client, ana, c["id"], "Física  Básica")
    for name in ("fisica basica", "FÍSICA BÁSICA", "Física Básica"):
        assert (await create_channel(client, ana, c["id"], name)).status_code == 409
    assert (await create_channel(client, ana, c["id"], "GERAL")).status_code == 409
    await new_channel(client, ana, other["id"], "Fisica basica")  # outra comunidade
    assert (await delete(client, ana, first)).status_code == 204
    await new_channel(client, ana, c["id"], "fisica basica")  # livre depois de apagado


async def test_twenty_first_channel_is_409_and_deleting_frees_a_slot(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    await seed_channels(c["id"], 3, deleted_at=WHEN)  # apagados nao contam
    await seed_channels(c["id"], 18)
    last = await new_channel(client, ana, c["id"], "vinte")
    assert (await create_channel(client, ana, c["id"], "vinte e um")).status_code == 409
    assert (await delete(client, ana, last)).status_code == 204
    await new_channel(client, ana, c["id"], "vinte e um")


async def test_create_private_adds_creator_and_requires_active_members(client):
    cid, ana, mod, bia, caio = await crew(client)
    duda, eva, fabi = await users(client, "duda", "eva", "fabi")
    await set_member(cid, eva, status="pending")
    await set_member(cid, fabi, status="banned", role="admin")
    for wrong in (duda, eva, fabi, {"id": str(uuid4())}):
        r = await create_channel(
            client, mod, cid, "Secreto", "private", member_ids=[bia["id"], wrong["id"]]
        )
        assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    assert await listing(client, ana, cid) == ["Geral"]  # nada ficou pela metade
    secret = await new_channel(client, mod, cid, "Secreto", inside=[bia, bia, mod])
    assert await inside(secret) == {mod["id"], bia["id"]}
    alone = await new_channel(client, mod, cid, "So eu", inside=[])
    assert await inside(alone) == {mod["id"]}


async def test_minor_enters_private_channel_only_in_private_community(client):
    ana = await make_user(client, "ana")
    leo = await make_user(client, "leo", birth_date=MINOR)
    private = await created(client, ana, visibility="private")
    public = await created(client, ana)
    for c in (private, public):
        await set_member(c["id"], leo)
    secret = await new_channel(client, ana, private["id"], "Secreto", inside=[leo])
    assert (await people(client, leo, secret)).status_code == 200
    r = await create_channel(
        client, ana, public["id"], "Secreto", "private", member_ids=[leo["id"]]
    )
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    other = await new_channel(client, ana, public["id"], "Secreto", inside=[])
    r = await add(client, ana, other, leo)
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND


# --- editar -----------------------------------------------------------------------------------


async def test_patch_name_and_topic(client):
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, ana, cid, "Avisos", topic="Provas")
    r = await patch(client, mod, chid, name="AVÍSOS")  # o proprio nome nao conflita
    assert r.status_code == 200 and (r.json()["name"], r.json()["topic"]) == ("AVÍSOS", "Provas")
    r = await patch(client, mod, chid, topic=None)
    assert r.status_code == 200 and (r.json()["name"], r.json()["topic"]) == ("AVÍSOS", None)
    assert (await patch(client, mod, chid, topic="  ")).json()["topic"] is None
    assert (await patch(client, mod, chid, name="geral")).status_code == 409
    assert (await patch(client, bia, chid, name="Meu")).status_code == 403
    await patch(client, mod, chid, name="Recados")
    await new_channel(client, ana, cid, "avisos")  # a chave antiga ficou livre


@pytest.mark.parametrize(
    "body",
    [
        {"name": None},
        {"name": "x" * 41},
        {"topic": "x" * 201},
        {"visibility": None},
        {"visibility": "private"},  # publico -> privado sem a lista
        {"visibility": "private", "member_ids": None},
        {"member_ids": []},
        {"visibility": "public", "member_ids": []},
        {"deleted_at": None},
    ],
)
async def test_patch_invalid_is_422(client, body):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    chid = await new_channel(client, ana, c["id"])
    assert (await patch(client, ana, chid, **body)).status_code == 422
    assert (await listing(client, ana, c["id"])) == ["Geral", "Avisos"]


async def test_making_private_revokes_who_is_left_out(client, revoked):
    cid, ana, mod, bia, caio = await crew(client)
    duda, eva = await users(client, "duda", "eva")
    await set_member(cid, duda, role="admin")
    await set_member(cid, eva, status="pending")
    chid = await new_channel(client, ana, cid)
    r = await patch(client, mod, chid, visibility="private", member_ids=[eva["id"]])
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    assert revoked == [] and await inside(chid) == set()

    r = await patch(client, mod, chid, visibility="private", member_ids=[bia["id"]])
    assert r.status_code == 200 and r.json()["visibility"] == "private"
    assert await inside(chid) == {mod["id"], bia["id"]}
    assert revoked == [(caio["id"], chid)]  # admins (ana, duda) continuam lendo
    assert (await people(client, caio, chid)).status_code == 404
    assert (await people(client, duda, chid)).status_code == 200
    # Repetir a visibilidade atual nao muda nada; a lista so vale na troca.
    assert (await patch(client, mod, chid, visibility="private", topic="x")).status_code == 200
    r = await patch(client, mod, chid, visibility="private", member_ids=[caio["id"]])
    assert r.status_code == 409
    assert await inside(chid) == {mod["id"], bia["id"]} and len(revoked) == 1


async def test_making_public_opens_to_all_and_forgets_the_list(client, revoked):
    cid, ana, mod, bia, caio = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[bia])
    r = await patch(client, mod, chid, visibility="public")
    assert r.status_code == 200 and r.json()["visibility"] == "public"
    assert revoked == [] and await inside(chid) == set()
    assert "Avisos" in await listing(client, caio, cid)
    r = await patch(client, ana, chid, visibility="private", member_ids=[caio["id"]])
    assert r.status_code == 200
    assert await inside(chid) == {ana["id"], caio["id"]}  # bia nao volta sozinha
    assert sorted(revoked) == sorted([(mod["id"], chid), (bia["id"], chid)])


# --- apagar -----------------------------------------------------------------------------------


@pytest.fixture
def changed(monkeypatch):
    calls = []

    async def record(session, channel_id):
        assert session.in_transaction()
        calls.append(str(channel_id))

    monkeypatch.setattr(events, "changed", record)
    return calls


async def test_delete_is_logical_and_admin_only(client, changed):
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[bia])
    for who in (mod, bia):
        assert (await delete(client, who, chid)).status_code == 403
    assert changed == []
    assert (await delete(client, ana, chid)).status_code == 204
    assert changed == [chid]  # quem assina o canal confere a leitura de novo e a perde
    r = await delete(client, ana, chid)
    assert r.status_code == 404 and r.json() == CHANNEL_NOT_FOUND
    assert await listing(client, bia, cid) == ["Geral"]
    async with SessionLocal() as s:
        assert (await s.get(Channel, UUID(chid))).deleted_at is not None


async def test_last_live_channel_is_kept_whatever_its_name(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    first = await geral(client, ana, c["id"])
    assert (await delete(client, ana, first)).status_code == 409
    other = await new_channel(client, ana, c["id"])
    assert (await delete(client, ana, first)).status_code == 204
    assert (await delete(client, ana, other)).status_code == 409
    assert await listing(client, ana, c["id"]) == ["Avisos"]


# --- membros do canal privado -----------------------------------------------------------------


async def test_member_list_shows_only_identity_and_hides_blocked(client):
    cid, ana, mod, bia, caio = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[bia, caio])
    r = await people(client, bia, chid)
    assert r.status_code == 200 and r.json()["public"] is False
    items = r.json()["items"]
    assert {i["id"] for i in items} == {mod["id"], bia["id"], caio["id"]}  # admin nao esta nele
    assert all(set(i) == {"id", "username", "display_name"} for i in items)
    async with SessionLocal() as s:
        s.add(Block(blocker_id=UUID(bia["id"]), blocked_id=UUID(caio["id"])))
        await s.commit()
    for who, other in ((bia, caio), (caio, bia)):
        found = {i["id"] for i in (await people(client, who, chid)).json()["items"]}
        assert found == {mod["id"], who["id"]} and other["id"] not in found


async def test_public_channel_has_no_member_list(client):
    cid, ana, mod, bia, _ = await crew(client)
    duda = await make_user(client, "duda")
    chid = await geral(client, ana, cid)
    for who in (ana, bia, duda):
        r = await people(client, who, chid)
        assert r.status_code == 200 and r.json() == {"items": [], "public": True}
    for call in (add, drop):
        assert (await call(client, mod, chid, bia)).status_code == 409
        assert (await call(client, bia, chid, bia)).status_code == 403


async def test_add_and_remove(client, revoked):
    cid, ana, mod, bia, caio = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[])
    for _ in range(2):  # idempotente
        r = await add(client, mod, chid, bia)
        assert r.status_code == 200 and r.json() == {"user_id": bia["id"], "in_channel": True}
    assert await inside(chid) == {mod["id"], bia["id"]}
    assert "Avisos" in await listing(client, bia, cid)
    # Ler o canal nao da poder sobre ele.
    assert (await add(client, bia, chid, caio)).status_code == 403
    assert (await drop(client, bia, chid, mod)).status_code == 403

    r = await drop(client, ana, chid, bia)
    assert r.status_code == 200 and r.json() == {"user_id": bia["id"], "in_channel": False}
    assert revoked == [(bia["id"], chid)]
    assert await listing(client, bia, cid) == ["Geral"]
    assert (await people(client, bia, chid)).json() == CHANNEL_NOT_FOUND
    r = await drop(client, ana, chid, bia)
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    assert len(revoked) == 1


async def test_add_who_is_not_an_active_member_is_the_same_404(client):
    cid, ana, mod, *_ = await crew(client)
    duda, eva, fabi = await users(client, "duda", "eva", "fabi")
    await set_member(cid, eva, status="pending")
    await set_member(cid, fabi, status="banned")
    chid = await new_channel(client, mod, cid, inside=[])
    for call in (add, drop):
        for target in (duda, eva, fabi, {"id": uuid4()}):
            r = await call(client, mod, chid, target)
            assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    assert await inside(chid) == {mod["id"]}


async def test_removing_an_admin_from_the_list_does_not_revoke(client, revoked):
    """O admin continua lendo todos os canais: avisar que perdeu o acesso seria falso."""
    cid, ana, mod, *_ = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[ana])
    assert (await drop(client, mod, chid, ana)).status_code == 200
    assert revoked == [] and (await people(client, ana, chid)).status_code == 200
    # Moderador pode sair do proprio canal, e ai deixa de o ver.
    assert (await drop(client, mod, chid, mod)).status_code == 200
    assert revoked == [(mod["id"], chid)]
    assert (await add(client, mod, chid, mod)).status_code == 404


# --- perda de acesso por papel e por vinculo --------------------------------------------------


@pytest.mark.parametrize("role", ["moderator", "member"])
async def test_demoted_admin_loses_private_channels_not_a_member_of(client, revoked, role):
    cid, ana, mod, *_ = await crew(client)
    duda = await make_user(client, "duda")
    await set_member(cid, duda, role="admin")
    other = await created(client, ana, name="Outra turma")
    await set_member(other["id"], duda, role="admin")
    await new_channel(client, ana, other["id"], "Alheio", inside=[])
    await new_channel(client, ana, cid, "Publico")
    lost = await new_channel(client, ana, cid, "Perde", inside=[])
    kept = await new_channel(client, ana, cid, "Fica", inside=[duda])
    gone = await new_channel(client, ana, cid, "Apagado", inside=[])
    assert (await delete(client, ana, gone)).status_code == 204

    assert (await set_role(client, ana, cid, duda, "admin")).status_code == 200
    assert (await set_role(client, ana, cid, mod, "member")).status_code == 200
    assert revoked == []  # continuar admin ou rebaixar quem so le por ser do canal
    assert (await set_role(client, ana, cid, duda, role)).status_code == 200
    assert revoked == [(duda["id"], lost)]
    assert (await people(client, duda, lost)).status_code == 404
    assert (await people(client, duda, kept)).status_code == 200


@pytest.mark.parametrize("how", ["leave", "remove", "ban"])
async def test_leaving_uses_only_the_community_event(client, revoked, monkeypatch, how):
    cid, ana, *_ = await crew(client)
    duda = await make_user(client, "duda")
    await set_member(cid, duda, role="admin")
    chid = await new_channel(client, ana, cid, inside=[duda])
    whole = []

    async def record(session, user_id, community_id):
        whole.append((str(user_id), str(community_id)))

    monkeypatch.setattr(events, "revoke_community", record)
    r = await {
        "leave": lambda: leave(client, duda, cid),
        "remove": lambda: remove(client, ana, cid, duda),
        "ban": lambda: ban(client, ana, cid, duda),
    }[how]()
    assert r.status_code == 200
    assert whole == [(duda["id"], cid)] and revoked == []
    assert (await people(client, duda, chid)).status_code == 404


# --- corridas ---------------------------------------------------------------------------------


async def test_two_creations_at_the_limit(client, slow_commit):  # noqa: F811
    cid, ana, mod, *_ = await crew(client)
    await seed_channels(cid, 18)  # com `Geral`, 19
    results = await asyncio.gather(
        create_channel(client, ana, cid, "um"), create_channel(client, mod, cid, "dois")
    )
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]


async def test_two_creations_with_the_same_name(client, slow_commit):  # noqa: F811
    cid, ana, mod, *_ = await crew(client)
    results = await asyncio.gather(
        create_channel(client, ana, cid, "Física"), create_channel(client, mod, cid, "fisica")
    )
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]


async def test_rename_and_create_with_the_same_name(client, slow_commit):  # noqa: F811
    cid, ana, mod, *_ = await crew(client)
    chid = await new_channel(client, ana, cid)
    results = await asyncio.gather(
        patch(client, ana, chid, name="Física"), create_channel(client, mod, cid, "fisica")
    )
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]


async def test_two_deletions_keep_one_channel(client, slow_commit):  # noqa: F811
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    first, other = await geral(client, ana, c["id"]), await new_channel(client, ana, c["id"])
    results = await asyncio.gather(delete(client, ana, first), delete(client, ana, other))
    assert sorted(r.status_code for r in results) == [204, 409], [r.text for r in results]


async def test_three_simultaneous_additions_make_one_row(client, slow_commit):  # noqa: F811
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[])
    results = await asyncio.gather(*[add(client, w, chid, bia) for w in (ana, mod, mod)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    assert await inside(chid) == {mod["id"], bia["id"]}


async def _change_while_waiting(change, request):
    """Faz `change(sessao)` sem confirmar, dispara `request` e so confirma com ele parado."""
    async with SessionLocal() as s:
        await change(s)
        task = asyncio.create_task(request)
        await wait_until_blocked()
        await s.commit()
    return await task


async def test_adding_who_is_being_removed_is_404(client):
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[])

    async def change(s):
        actor = await s.get(User, UUID(ana["id"]))
        await members.remove_member(s, actor, UUID(cid), UUID(bia["id"]))

    r = await _change_while_waiting(change, add(client, mod, chid, bia))
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    assert await inside(chid) == {mod["id"]}


@pytest.mark.parametrize("op", ["create", "patch", "add"])
async def test_permission_is_reread_after_the_lock(client, op):
    """O moderador e rebaixado enquanto espera a trava da comunidade."""
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, mod, cid, inside=[])

    async def change(s):
        actor = await s.get(User, UUID(ana["id"]))
        await members.change_role(s, actor, UUID(cid), UUID(mod["id"]), "member")

    request = {
        "create": lambda: create_channel(client, mod, cid, "Novo"),
        "patch": lambda: patch(client, mod, chid, name="Novo"),
        "add": lambda: add(client, mod, chid, bia),
    }[op]()
    assert (await _change_while_waiting(change, request)).status_code == 403


@pytest.mark.parametrize("what", ["banned", "community_deleted"])
async def test_losing_the_channel_while_waiting_is_the_same_404(client, what):
    cid, ana, mod, *_ = await crew(client)
    chid = await new_channel(client, mod, cid)

    async def change(s):
        actor = await s.get(User, UUID(ana["id"]))
        if what == "banned":
            await members.ban(s, actor, UUID(cid), UUID(mod["id"]))
        else:
            await service.delete_community(s, actor, UUID(cid))

    r = await _change_while_waiting(change, patch(client, mod, chid, name="Novo"))
    assert r.status_code == 404 and r.json() == CHANNEL_NOT_FOUND


@pytest.mark.parametrize("op", ["create", "patch", "add"])
async def test_adding_who_is_becoming_minor_waits_without_deadlock(client, op):
    """`PATCH /me` com `username` novo segura a linha do usuario e ainda vai travar a comunidade."""
    cid, ana, mod, bia, _ = await crew(client)
    secret = await new_channel(client, mod, cid, "Secreto", inside=[])
    public = await new_channel(client, mod, cid, "Publico")
    inviting = {"visibility": "private", "member_ids": [bia["id"]]}
    async with SessionLocal() as s:
        await service.lock_user_communities(s, UUID(bia["id"]))
        user = await s.get(User, UUID(bia["id"]))
        user.username, user.birth_date = "bia2", date(2015, 1, 1)
        await s.flush()
        request = {
            "create": lambda: create_channel(client, mod, cid, "Novo", **inviting),
            "patch": lambda: patch(client, mod, public, **inviting),
            "add": lambda: add(client, mod, secret, bia),
        }[op]()
        task = asyncio.create_task(request)
        await wait_until_blocked()
        await members.leave_public_communities(s, user)
        await s.commit()
    r = await task
    assert r.status_code == 404 and r.json() == MEMBER_NOT_FOUND
    async with SessionLocal() as s:
        total = select(func.count()).select_from(ChannelMember)
        assert await s.scalar(total.where(ChannelMember.user_id == UUID(bia["id"]))) == 0


async def test_making_private_with_many_members(client, revoked):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    others = await fill_members(c["id"], 60)
    chid = await new_channel(client, ana, c["id"])
    r = await patch(client, ana, chid, visibility="private", member_ids=others[:20])
    assert r.status_code == 200, r.text
    assert await inside(chid) == {ana["id"], *others[:20]}
    assert sorted(revoked) == sorted((u, chid) for u in others[20:])


# --- matriz de rotas --------------------------------------------------------------------------

# cenario -> (comunidade, canal, vinculo do visitante, papel gravado, esta no canal)
SCENARIOS = {
    "private_channel_visitor": ("public", "private", None, None, False),
    "private_channel_member_outside": ("public", "private", "active", "member", False),
    "private_channel_moderator_outside": ("public", "private", "active", "moderator", False),
    "private_channel_pending_inside": ("public", "private", "pending", "admin", True),
    "private_channel_banned_inside": ("public", "private", "banned", "admin", True),
    "private_community_outsider": ("private", "public", None, None, False),
    "private_community_pending": ("private", "public", "pending", "admin", True),
    "private_community_banned": ("private", "public", "banned", "admin", True),
    "private_community_moderator_outside": ("private", "private", "active", "moderator", False),
    "public_banned": ("public", "public", "banned", "admin", False),
    "public_minor": ("public", "public", None, None, False),
    "public_minor_admin": ("public", "private", "active", "admin", True),
    "public_without_username": ("public", "public", None, None, False),
    "channel_deleted": ("public", "public", "active", "admin", True),
    "community_deleted": ("public", "public", "active", "admin", True),
}


async def unreadable_channel(client, scenario) -> tuple[dict, str, dict]:
    """Monta um cenario de `SCENARIOS`: (visitante que nao le, canal, um membro do canal)."""
    visibility, channel_visibility, status, role, is_inside = SCENARIOS[scenario]
    ana, caio = await users(client, "ana", "caio")
    viewer = await make_user(
        client,
        None if scenario == "public_without_username" else "bia",
        birth_date=MINOR if "minor" in scenario else "2000-01-01",
    )
    c = await created(client, ana, visibility=visibility)
    await set_member(c["id"], caio)
    if status:
        await set_member(c["id"], viewer, status=status, role=role)
    if channel_visibility == "private":
        chid = await new_channel(client, ana, c["id"], inside=[caio])
    else:
        chid = await new_channel(client, ana, c["id"])
    async with SessionLocal() as s:
        if is_inside:
            s.add(ChannelMember(channel_id=UUID(chid), user_id=UUID(viewer["id"])))
        if scenario == "channel_deleted":
            await s.execute(update(Channel).where(Channel.id == UUID(chid)).values(deleted_at=WHEN))
        if scenario == "community_deleted":
            await s.execute(
                update(Community).where(Community.id == UUID(c["id"])).values(deleted_at=WHEN)
            )
        await s.commit()
    return viewer, chid, caio


@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("route", CHANNEL_ROUTES, ids=route_id)
async def test_every_channel_route_returns_404_when_not_readable(client, route, scenario):
    viewer, chid, caio = await unreadable_channel(client, scenario)
    method, path, body = route
    for values in (
        {"channel_id": chid, "user_id": caio["id"]},
        {"channel_id": uuid4(), "user_id": uuid4()},
    ):
        r = await client.request(method, path.format(**values), json=body, headers=auth(viewer))
        assert r.status_code == 404 and r.json() == CHANNEL_NOT_FOUND, r.text


def test_channel_route_matrix_is_complete():
    paths = create_app().openapi()["paths"]
    declared = {
        (method.upper(), path)
        for path, methods in paths.items()
        if "{channel_id}" in path
        for method in methods
    }
    assert declared and declared == {(m, p) for m, p, _ in CHANNEL_ROUTES}
