"""Denuncia de mensagens de canal, ocultacao, script do operador e exclusao por papel."""

import asyncio
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.communities import messages
from estudos.modules.communities.models import Channel, Community, Message
from estudos.modules.moderation import service
from estudos.modules.moderation.models import Report
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.test_channels import crew, geral, new_channel
from tests.test_communities import (
    ids,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import ban, remove, rows, users, wait_until_blocked
from tests.test_follows import MINOR, make_user
from tests.test_messages import (
    FILE_NOT_FOUND,
    MESSAGE_NOT_FOUND,
    block,
    erase,
    link,
    listed,
    make_unreadable,
    pdf,
    room,
    row,
    sent,
)
from tests.test_realtime import (
    connect,  # noqa: F401  (fixture)
    drain,
    event,
    live,  # noqa: F401  (fixture)
    settled,
)
from tests.test_reports import RECEIVED, people, report_rows, run_script
from tests.test_reports import report as report_target


async def report(client, who, mid, reason="spam", **extra):
    return await report_target(client, who, "message", mid, reason, **extra)


async def reported(client, mid, *reporters) -> None:
    for who in reporters:
        r = await report(client, who, mid)
        assert r.status_code == 201, r.text
        assert r.json() == RECEIVED


async def operator_hide(mid, hidden: bool) -> None:
    async with SessionLocal() as s:
        await service.set_hidden(s, "message", UUID(mid), hidden=hidden)


# --- denunciar --------------------------------------------------------------------------------


async def test_report_readable_message_and_repeating_does_not_duplicate(client):
    _, chid, _, _, bia, caio = await room(client)
    visitor, m = await make_user(client, "duda"), await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], caio, visitor)  # quem so ve a previa tambem denuncia
    r = await report(client, caio, m["id"], "abuso", details="de novo")
    assert r.status_code == 201 and r.json() == RECEIVED
    stored = await report_rows()
    assert [(x.target_type, str(x.target_id), str(x.reporter_id)) for x in stored] == [
        ("message", m["id"], caio["id"]),
        ("message", m["id"], visitor["id"]),
    ]
    assert stored[0].reason == "spam" and stored[0].details is None


async def test_restricted_minor_reports_in_a_private_community(client):
    cid, chid, _, _, bia, _ = await room(client, visibility="private")
    minor = await make_user(client, "teen", birth_date=MINOR)
    await set_member(cid, minor)
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], minor)


@pytest.mark.parametrize(
    "why",
    [
        "outsider",
        "private_channel",
        "banned",
        "removed",
        "deleted",
        "hidden",
        "blocked_by_author",
        "blocked_author",
    ],
)
async def test_unreadable_message_is_the_same_404_as_a_missing_one(client, why):
    cid, ana, _, bia, caio = await crew(client, visibility="private")
    who = await make_user(client, "duda") if why == "outsider" else caio
    if why == "private_channel":
        chid = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    else:
        chid = await geral(client, ana, cid)
    m = await sent(client, bia, chid, "ofensa")
    if why == "banned":
        assert (await ban(client, ana, cid, caio)).is_success
    elif why == "removed":
        assert (await remove(client, ana, cid, caio)).is_success
    elif why == "deleted":
        assert (await erase(client, bia, m["id"])).status_code == 204
    elif why in ("hidden", "blocked_by_author", "blocked_author"):
        await make_unreadable(why, m["id"], bia, caio)
    for mid in (m["id"], uuid4()):
        r = await report(client, who, mid)
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert await report_rows() == []


async def test_own_message_is_422_even_under_review(client):
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "minha")
    assert (await report(client, bia, m["id"])).status_code == 422
    await make_unreadable("hidden", m["id"], bia)
    assert (await report(client, bia, m["id"])).status_code == 422
    assert await report_rows() == []


# --- ocultacao automatica ---------------------------------------------------------------------


async def test_three_distinct_reporters_hide_message_and_its_attachment(client):
    _, chid, ana, mod, bia, caio = await room(client)
    file_id = await pdf(client, bia)
    m = await sent(client, bia, chid, "ofensa", attachment_file_ids=[file_id])
    await reported(client, m["id"], ana, mod)
    assert (await row(m["id"])).hidden_at is None
    [seen] = await listed(client, bia, chid)
    assert seen == m  # o autor nao fica sabendo de denuncia nenhuma
    assert (await link(client, caio, file_id)).status_code == 200

    await reported(client, m["id"], caio)
    assert (await row(m["id"])).hidden_at is not None
    for who in (ana, mod, caio, await make_user(client, "duda")):
        assert await listed(client, who, chid) == []
        r = await link(client, who, file_id)
        assert r.status_code == 404 and r.json() == FILE_NOT_FOUND
    [mine] = await listed(client, bia, chid)
    assert mine == {**m, "status": "em_analise"}  # nem quem denunciou, nem quantos
    assert (await link(client, bia, file_id)).status_code == 200


async def test_three_reports_from_the_same_user_do_not_hide(client):
    _, chid, _, _, bia, caio = await room(client)
    m = await sent(client, bia, chid, "oi")
    await reported(client, m["id"], caio, caio, caio)
    assert (await row(m["id"])).hidden_at is None
    assert len(await report_rows()) == 1


async def test_simultaneous_reports_hide_once_and_keep_every_report(client, slow_commit):  # noqa: F811
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    duda = await make_user(client, "duda")
    results = await asyncio.gather(*[report(client, w, m["id"]) for w in (ana, mod, caio, duda)])
    assert [r.status_code for r in results] == [201] * 4, [r.text for r in results]
    assert len(await report_rows()) == 4
    assert (await row(m["id"])).hidden_at is not None


async def test_fourth_report_waiting_for_the_third_is_kept_and_does_not_hide_again(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    duda = await make_user(client, "duda")
    await reported(client, m["id"], ana, mod)
    async with SessionLocal() as s:  # a terceira denuncia, ainda sem commit
        target = await service._lock(s, Message, UUID(m["id"]))
        s.add(
            Report(
                reporter_id=UUID(caio["id"]),
                target_type="message",
                target_id=target.id,
                reason="spam",
            )
        )
        target.hidden_at = first = await s.scalar(select(func.now()))
        await s.flush()
        task = asyncio.create_task(report(client, duda, m["id"]))
        await wait_until_blocked()
        await s.commit()
    assert (await task).status_code == 201
    assert (await row(m["id"])).hidden_at == first
    assert len(await report_rows()) == 4


async def test_message_deleted_while_the_third_report_waits_is_not_hidden(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], ana, mod)
    async with SessionLocal() as s:
        await messages.delete_message(s, await s.get(User, UUID(bia["id"])), UUID(m["id"]))
        task = asyncio.create_task(report(client, caio, m["id"]))
        await wait_until_blocked()
        await s.commit()
    assert (await task).status_code == 201
    saved = await row(m["id"])
    assert saved.deleted_at is not None and saved.hidden_at is None


# --- revisao do operador ----------------------------------------------------------------------


async def test_restore_brings_the_message_back_and_it_is_not_auto_hidden_again(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "nada demais")
    await reported(client, m["id"], ana, mod, caio)
    await operator_hide(m["id"], False)
    for who in (ana, bia, caio):
        assert await listed(client, who, chid) == [m]
    assert {r.status for r in await report_rows()} == {"dismissed"}
    await reported(client, m["id"], *await people(client, 3))
    assert (await row(m["id"])).hidden_at is None


async def test_dismiss_turns_off_automatic_hiding_only_for_that_message(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m, other = await sent(client, bia, chid, "um"), await sent(client, bia, chid, "dois")
    await reported(client, m["id"], ana)
    assert await run_script(["dismiss", str((await report_rows())[0].id)]) == 0
    newcomers = await people(client, 1)
    await reported(client, m["id"], mod, caio, *newcomers)
    assert (await row(m["id"])).hidden_at is None
    await reported(client, other["id"], ana, mod, caio)
    assert (await row(other["id"])).hidden_at is not None


# --- tempo real -------------------------------------------------------------------------------


async def test_open_channels_reread_when_moderation_changes_a_message(client, connect, live):  # noqa: F811
    """O caminho inteiro: denuncia ou script, commit, NOTIFY, hub, quadro e releitura."""
    cid, chid, ana, mod, bia, caio = await room(client)
    other = await new_channel(client, ana, cid)
    m = await sent(client, bia, chid, "ofensa")
    await settled()
    here, there = await connect(ana, chid), await connect(ana, other)

    async def frames() -> list[dict]:
        await settled()
        assert await drain(there) == []
        return await drain(here)

    await reported(client, m["id"], mod, caio)
    assert await frames() == []  # denuncia que nao oculta nao avisa ninguem
    await reported(client, m["id"], await make_user(client, "duda"))
    assert await frames() == [event(chid)]
    assert await listed(client, ana, chid) == []

    assert await run_script(["restore", "message", m["id"]]) == 0
    assert await frames() == [event(chid)]
    assert ids(await listed(client, ana, chid)) == [m["id"]]
    assert await run_script(["hide", "message", m["id"]]) == 0
    assert await frames() == [event(chid)]
    assert await listed(client, ana, chid) == []

    assert await run_script(["hide", "message", m["id"]]) == 0  # ja oculta: nada mudou
    assert await run_script(["hide", "message", str(uuid4())]) == 1
    assert await frames() == []


# --- script do operador -----------------------------------------------------------------------


async def test_script_lists_message_with_community_channel_and_author(client, capsys):
    cid, ana, mod, bia, caio = await crew(client, name="Turma do ENEM", visibility="private")
    chid = await new_channel(client, ana, cid, "Avisos", inside=[mod, bia, caio])
    m = await sent(client, bia, chid, "Linha um\nlinha dois " + "x" * 300)
    file_id = await pdf(client, bia)
    only_file = await sent(client, bia, chid, attachment_file_ids=[file_id])
    await reported(client, m["id"], ana, mod)
    await reported(client, only_file["id"], ana)
    capsys.readouterr()

    async def lines(*argv) -> dict[str, list[str]]:
        assert await run_script(["list", *argv]) == 0
        out = capsys.readouterr().out.splitlines()
        return {x["id"]: [ln for ln in out if x["id"] in ln] for x in (m, only_file)}

    found = await lines()
    assert len(found[m["id"]]) == 2
    line = found[m["id"]][0]
    for part in ("| message |", "Turma do ENEM", "#Avisos", "@bia", "2 denunciante", "[visivel]"):
        assert part in line, line
    body = line[line.index("Linha um") :]
    assert body.startswith("Linha um linha dois xxx") and len(body) == 200
    assert "(sem texto)" in found[only_file["id"]][0]

    assert await run_script(["hide", "message", m["id"]]) == 0
    capsys.readouterr()
    assert "[oculto]" in (await lines())[m["id"]][0]
    assert (await lines("--open"))[m["id"]] == []  # `hide` resolveu as denuncias
    assert (await erase(client, mod, m["id"])).status_code == 204
    assert "[apagado]" in (await lines())[m["id"]][0]


async def test_script_lists_message_of_a_deleted_community(client, capsys):
    cid, chid, ana, _, bia, _ = await room(client, name="Turma antiga")
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], ana)
    async with SessionLocal() as s:
        now = await s.scalar(select(func.now()))
        (await s.get(Community, UUID(cid))).deleted_at = now
        (await s.get(Channel, UUID(chid))).deleted_at = now
        await s.commit()
    assert await run_script(["list"]) == 0
    out = capsys.readouterr().out
    assert "Turma antiga" in out and "#Geral" in out and "ofensa" in out


async def test_script_hides_and_restores_message(client, capsys):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    assert await run_script(["hide", "message", m["id"]]) == 0
    assert await listed(client, ana, chid) == []
    assert [i["status"] for i in await listed(client, bia, chid)] == ["em_analise"]
    assert await run_script(["restore", "message", m["id"]]) == 0
    assert await listed(client, ana, chid) == [m]

    assert (await erase(client, bia, m["id"])).status_code == 204
    capsys.readouterr()
    for argv in (
        ["hide", "message", str(uuid4())],
        ["restore", "message", str(uuid4())],
        ["restore", "message", m["id"]],  # apagada: nunca volta
        ["dismiss", str(uuid4())],
    ):
        assert await run_script(argv) == 1
        assert argv[-1] in capsys.readouterr().err
    saved = await row(m["id"])
    assert saved.deleted_at is not None and saved.hidden_at is None


# --- exclusao por papel (regressao da Task 7) -------------------------------------------------


@pytest.mark.parametrize("author_role", ["member", "moderator", "admin"])
async def test_moderator_deletes_message_of_any_role_and_the_author_keeps_it(client, author_role):
    cid, chid, ana, mod, bia, caio = await room(client)
    [duda] = await users(client, "duda")
    await set_member(cid, duda, role="moderator")
    author = {"member": bia, "moderator": duda, "admin": ana}[author_role]
    m = await sent(client, author, chid, "ofensa")
    before = await rows(cid)
    r = await erase(client, caio, m["id"])  # membro comum le, mas nao modera
    assert r.status_code == 403
    assert (await erase(client, mod, m["id"])).status_code == 204
    for who in (author, mod, caio):
        assert await listed(client, who, chid) == []
    assert (await row(m["id"])).deleted_by == UUID(mod["id"])
    after = await rows(cid)
    assert after == before and after[author["id"]] == ("active", author_role)
    await sent(client, author, chid, "continuo aqui")


async def test_moderator_outside_a_private_channel_cannot_delete_nor_report(client):
    cid, ana, mod, bia, _ = await crew(client)
    chid = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    m = await sent(client, bia, chid, "oi")
    for r in (await erase(client, mod, m["id"]), await report(client, mod, m["id"])):
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert (await row(m["id"])).deleted_at is None


async def test_moderator_deletes_message_hidden_by_reports(client):
    """Oculta por denuncias, a moderacao ainda a apaga e o corpo fica como prova."""
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], ana, mod, caio)
    assert (await erase(client, caio, m["id"])).json() == MESSAGE_NOT_FOUND
    assert (await erase(client, mod, m["id"])).status_code == 204
    assert (await row(m["id"])).body == "ofensa"
    assert await listed(client, bia, chid) == []


async def test_blocking_after_the_report_does_not_undo_it(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], ana, mod)
    await block(bia, ana)
    await reported(client, m["id"], caio)
    assert (await row(m["id"])).hidden_at is not None


async def test_reports_of_messages_are_not_readable(client):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "ofensa")
    await reported(client, m["id"], ana)
    for who in (ana, bia):
        assert (await client.get("/reports", headers=auth(who))).status_code == 405
        assert await listed(client, who, chid) == [m]
