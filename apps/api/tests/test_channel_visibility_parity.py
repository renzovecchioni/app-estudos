"""Paridade entre a regra pura (`can_read_channel`) e o SQL (`readable_channels`), e entre
`can_write_channel` e `can_write_here` (que parte de um canal ja lido).

`channel_readers` (varios usuarios de uma vez, usada pelo tempo real) entra na mesma conta.

Produto cartesiano COMPLETO (visitante x comunidade x vinculo x papel x canal x estar no canal x
apagados), gravado direto no banco: inclui estados que as rotas nao criam (menor em publica,
banido com papel de admin, linha em canal publico), para provar que a leitura protege sozinha.
"""

import itertools
from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import insert, select

from estudos.core.db import SessionLocal
from estudos.modules.communities.models import Channel, ChannelMember, Community, CommunityMember
from estudos.modules.communities.policy import can_read_channel, can_write_channel
from estudos.modules.communities.visibility import (
    CHANNEL_NOT_FOUND,
    can_write_here,
    channel_readers,
    get_readable_channel,
    readable_channels,
)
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
CHANNELS = list(itertools.product(VISIBILITIES, (False, True), (False, True)))


async def test_pure_and_sql_agree_on_every_combination():
    viewers = {kind: _user_row(*spec) for kind, spec in VIEWERS.items()}
    # Admin de TODAS e dentro de TODOS os canais: o acesso dele nunca pode valer para o visitante.
    other = _user_row(ADULT, True)
    communities, members, channels, channel_members, cases = [], [], [], [], {}
    for visibility, deleted, (member_status, role) in itertools.product(
        VISIBILITIES, (False, True), MEMBERSHIPS
    ):
        cid = uuid4()
        communities.append(
            {
                "id": cid,
                "name": "Comunidade",
                "category": "enem",
                "visibility": visibility,
                "join_policy": "open" if visibility == "public" else "invite",
                "deleted_at": GONE if deleted else None,
            }
        )
        members.append(
            {"community_id": cid, "user_id": other["id"], "role": "admin", "status": "active"}
        )
        if member_status is not None:
            members += [
                {"community_id": cid, "user_id": v["id"], "role": role, "status": member_status}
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
            inside = [other, *viewers.values()] if in_channel else [other]
            channel_members += [{"channel_id": chid, "user_id": u["id"]} for u in inside]
            cases[chid] = (
                cid,
                visibility,
                deleted or channel_deleted,
                member_status,
                role,
                channel_visibility,
                in_channel,
            )
    async with SessionLocal() as s:
        await s.execute(insert(User), [*viewers.values(), other])
        await s.execute(insert(Community), communities)
        await s.execute(insert(CommunityMember), members)
        await s.execute(insert(Channel), channels)
        await s.execute(insert(ChannelMember), channel_members)
        await s.commit()

    checked, readable, writable, mismatches = 0, {}, dict.fromkeys(viewers, 0), []
    async with SessionLocal() as s:
        everyone = {row["id"] for row in viewers.values()} | {uuid4()}  # um id que nao existe
        readers = {chid: await channel_readers(s, chid, everyone) for chid in cases}
        assert await channel_readers(s, uuid4(), everyone) == set()
        assert await channel_readers(s, next(iter(cases)), set()) == set()
        for kind, row in viewers.items():
            viewer = await s.get(User, row["id"])
            condition = readable_channels(viewer)
            alone = set(await s.scalars(select(Channel.id).where(condition)))
            # Com `Community` e `CommunityMember` tambem na consulta externa, nada se confunde.
            joined = set(
                await s.scalars(
                    select(Channel.id)
                    .join(Community, Community.id == Channel.community_id)
                    .join(CommunityMember, CommunityMember.community_id == Community.id)
                    .where(condition)
                )
            )
            assert alone == joined
            readable[kind] = len(alone)
            for chid, case in cases.items():
                cid, visibility, gone, member_status, role, channel_visibility, in_channel = case
                facts = {
                    "visibility": visibility,
                    "status": member_status,
                    # O papel que vale e o de vinculo ativo, como em `active_role`.
                    "role": role if member_status == "active" else None,
                    "channel_visibility": channel_visibility,
                    "in_channel": in_channel,
                    "viewer_participates": can_participate(viewer.birth_date, viewer.username),
                    "restricted_minor": is_restricted_minor(viewer.birth_date),
                }
                expected = not gone and can_read_channel(**facts)
                may_write = not gone and can_write_channel(**facts)
                try:
                    channel, community, membership = await get_readable_channel(s, viewer, chid)
                    one = True
                    writes = can_write_here(viewer, community, membership)
                    got = (membership.status, membership.role) if membership else (None, None)
                    assert (channel.id, community.id, got) == (chid, cid, (member_status, role))
                    assert membership is None or membership.user_id == viewer.id
                except HTTPException as exc:
                    assert (exc.status_code, exc.detail) == (404, CHANNEL_NOT_FOUND)
                    one = writes = False
                checked += 1
                writable[kind] += writes
                many = viewer.id in readers[chid]
                if (chid in alone, one, many, writes) != (expected, expected, expected, may_write):
                    mismatches.append((kind, *case[1:]))
    assert not mismatches, mismatches[:10]
    assert checked == 4 * (2 * 2 * 10) * (2 * 2 * 2)
    # Publicos: as comunidades visiveis (10, 6, 3, 3) x 2 (dentro ou fora do canal).
    # Privados, por comunidade visivel como ativo: 3 papeis dentro + so o admin de fora = 4.
    assert readable == {
        "adult": 10 * 2 + 2 * 4,
        "adult_without_username": 6 * 2 + 2 * 4,
        "minor": 3 * 2 + 4,
        "no_birth_date": 3 * 2 + 4,
    }
    # So membro ativo: 3 papeis x 2 + 4 privados em cada comunidade em que o vinculo vale.
    assert writable == {
        "adult": 10 + 10,
        "adult_without_username": 10,
        "minor": 10,
        "no_birth_date": 10,
    }
