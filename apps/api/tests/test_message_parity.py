"""Paridade entre a regra pura (`can_read_channel` + `can_read_message`) e o SQL
(`readable_messages`).

Produto cartesiano COMPLETO gravado direto no banco: visitante (adulto, sem username, menor, sem
data) x comunidade (visibilidade e politica de entrada) x vinculo e papel x canal (visibilidade,
estar nele, apagado) x autor (o proprio visitante ou outro; idade; bloqueio em cada sentido) x
oculta x apagada. Cada visitante e tambem autor, entao "autor e o visitante" sai do mesmo produto.
"""

import itertools
from datetime import UTC, date, datetime
from typing import NamedTuple
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import false, insert, select, true

from estudos.core.db import SessionLocal
from estudos.modules.communities import visibility as vis
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Message,
)
from estudos.modules.communities.policy import can_read_channel, can_read_message
from estudos.modules.profiles.models import Block
from estudos.modules.profiles.policy import can_participate
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor
from tests.test_community_visibility_parity import (
    ADULT,
    MEMBERSHIPS,
    VIEWERS,
    VISIBILITIES,
    _user_row,
)

GONE = datetime(2026, 12, 1, tzinfo=UTC)
COMMUNITIES = [("public", "open"), ("public", "approval"), ("private", "invite")]
CHANNELS = list(itertools.product(VISIBILITIES, (False, True), (False, True)))
AGES = (ADULT, date(2015, 1, 1), None)
BLOCKS = (None, "viewer_blocks", "author_blocks")
BOOLS = (False, True)


class Case(NamedTuple):
    community: str
    status: str | None
    role: str | None
    channel: str
    in_channel: bool
    channel_deleted: bool
    author_id: UUID
    hidden: bool
    deleted: bool


class World(NamedTuple):
    viewers: dict[str, dict]
    births: dict[UUID, date | None]
    blocked: set[UUID]  # autores com bloqueio com todo visitante, em um dos sentidos
    cases: dict[UUID, Case]


async def _build() -> World:
    viewers = {kind: _user_row(*spec) for kind, spec in VIEWERS.items()}
    others, blocks, blocked = [], [], set()
    for age, block in itertools.product(AGES, BLOCKS):
        author = _user_row(age, True)
        others.append(author)
        if block:
            blocked.add(author["id"])
            pairs = [(v["id"], author["id"]) for v in viewers.values()]
            blocks += [
                {"blocker_id": a, "blocked_id": b}
                for a, b in (pairs if block == "viewer_blocks" else [p[::-1] for p in pairs])
            ]
    authors = [*others, *viewers.values()]
    communities, members, channels, inside, messages, cases = [], [], [], [], [], {}
    for (visibility, policy), (status, role) in itertools.product(COMMUNITIES, MEMBERSHIPS):
        cid = uuid4()
        communities.append(
            {
                "id": cid,
                "name": "Comunidade",
                "category": "enem",
                "visibility": visibility,
                "join_policy": policy,
            }
        )
        if status is not None:
            members += [
                {"community_id": cid, "user_id": v["id"], "role": role, "status": status}
                for v in viewers.values()
            ]
        for i, (channel_visibility, in_channel, channel_deleted) in enumerate(CHANNELS):
            chid = uuid4()
            channels.append(
                {
                    "id": chid,
                    "community_id": cid,
                    "name": f"c{i}",
                    "name_key": f"c{i}",
                    "visibility": channel_visibility,
                    "deleted_at": GONE if channel_deleted else None,
                }
            )
            if in_channel:
                inside += [{"channel_id": chid, "user_id": v["id"]} for v in viewers.values()]
            for author, hidden, deleted in itertools.product(authors, BOOLS, BOOLS):
                mid = uuid4()
                messages.append(
                    {
                        "id": mid,
                        "channel_id": chid,
                        "author_id": author["id"],
                        "body": "oi",
                        "hidden_at": GONE if hidden else None,
                        "deleted_at": GONE if deleted else None,
                    }
                )
                cases[mid] = Case(
                    visibility,
                    status,
                    role,
                    channel_visibility,
                    in_channel,
                    channel_deleted,
                    author["id"],
                    hidden,
                    deleted,
                )
    async with SessionLocal() as s:
        for model, rows in (
            (User, authors),
            (Block, blocks),
            (Community, communities),
            (CommunityMember, members),
            (Channel, channels),
            (ChannelMember, inside),
            (Message, messages),
        ):
            await s.execute(insert(model), rows)
        await s.commit()
    return World(viewers, {a["id"]: a["birth_date"] for a in authors}, blocked, cases)


def _expected(world: World, viewer: User, case: Case) -> bool:
    channel_readable = not case.channel_deleted and can_read_channel(
        visibility=case.community,
        status=case.status,
        role=case.role if case.status == "active" else None,
        channel_visibility=case.channel,
        in_channel=case.in_channel,
        viewer_participates=can_participate(viewer.birth_date, viewer.username),
        restricted_minor=is_restricted_minor(viewer.birth_date),
    )
    return can_read_message(
        channel_readable=channel_readable,
        is_author=case.author_id == viewer.id,
        hidden=case.hidden,
        deleted=case.deleted,
        blocked=case.author_id in world.blocked,
        community_visibility=case.community,
        author_is_adult=not is_restricted_minor(world.births[case.author_id]),
    )


async def _compare(s, world: World) -> tuple[int, dict[str, int], list[tuple[str, UUID]]]:
    """(pares conferidos, legiveis no SQL por visitante, pares em que SQL e regra discordam)."""
    checked, readable, mismatches = 0, {}, []
    for kind, row in world.viewers.items():
        viewer = await s.get(User, row["id"])
        found = set(await s.scalars(select(Message.id).where(vis.readable_messages(viewer))))
        readable[kind] = len(found)
        for mid, case in world.cases.items():
            checked += 1
            if (mid in found) != _expected(world, viewer, case):
                mismatches.append((kind, mid))
    return checked, readable, mismatches


async def test_pure_and_sql_agree_on_every_combination():
    world = await _build()
    async with SessionLocal() as s:
        checked, readable, mismatches = await _compare(s, world)
        assert not mismatches, [(k, world.cases[m]) for k, m in mismatches[:10]]
        # visitantes x comunidades x vinculos x canais x autores x (oculta, apagada)
        assert checked == 4 * (3 * 10) * 8 * (9 + 4) * 4
        # Canais legiveis por comunidade: publicos (vinculos que veem x 2) + 4 privados.
        #   adulto: 2 x (7 x 2 + 4) = 36 em publicas; sem username: 2 x (3 x 2 + 4) = 20;
        #   menores: 0; e 3 x 2 + 4 = 10 na privada para todos.
        # Mensagens por canal: 2 proprias (a oculta inclusive) + as dos outros, nem ocultas nem
        # apagadas nem de bloqueado: 2 adultos em publica, 6 autores em privada.
        assert readable == {
            "adult": 36 * (2 + 2) + 10 * (2 + 6),
            "adult_without_username": 20 * (2 + 2) + 10 * (2 + 6),
            "minor": 10 * (2 + 6),
            "no_birth_date": 10 * (2 + 6),
        }

        # Com autor, canal e comunidade tambem na consulta externa, nada se confunde.
        for row in world.viewers.values():
            viewer = await s.get(User, row["id"])
            condition = vis.readable_messages(viewer)
            alone = set(await s.scalars(select(Message.id).where(condition)))
            joined = await s.scalars(
                select(Message.id)
                .join(User, User.id == Message.author_id)
                .join(Channel, Channel.id == Message.channel_id)
                .join(Community, Community.id == Channel.community_id)
                .where(condition)
            )
            assert set(joined) == alone

            # A porta por id usa a mesma condicao: uma amostra de todos os canais basta.
            for mid in list(world.cases)[::97]:
                try:
                    one = (await vis.get_readable_message(s, viewer, mid)).id == mid
                except HTTPException as exc:
                    assert (exc.status_code, exc.detail) == (404, vis.MESSAGE_NOT_FOUND)
                    one = False
                assert one == (mid in alone)


@pytest.mark.parametrize(
    "clause,without,only",
    [
        ("blocked_with_author", false, lambda w, c: c.author_id in w.blocked),
        ("author_is_adult", true, lambda w, c: is_restricted_minor(w.births[c.author_id])),
    ],
)
async def test_parity_breaks_without_a_clause(monkeypatch, clause, without, only):
    """Prova que o produto acima perceberia a falta da clausula (de bloqueio ou de idade)."""
    world = await _build()
    monkeypatch.setattr(vis, clause, lambda *_: without())
    async with SessionLocal() as s:
        _, _, mismatches = await _compare(s, world)
    assert mismatches
    assert all(only(world, world.cases[mid]) for _, mid in mismatches)
