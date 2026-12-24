"""Paridade entre a regra pura (`can_see_community`) e o SQL (`visible_communities`).

Produto cartesiano COMPLETO (visitante x visibilidade x apagada x vinculo x papel), gravado
direto no banco: inclui estados que as rotas nao criam (menor em publica, banido com papel de
admin), para provar que a leitura protege sozinha.
"""

import itertools
from datetime import UTC, date, datetime
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import insert, select

from estudos.core.db import SessionLocal
from estudos.modules.communities.models import Community, CommunityMember
from estudos.modules.communities.policy import ROLES, can_see_community
from estudos.modules.communities.visibility import get_visible_community, visible_communities
from estudos.modules.profiles.policy import can_participate
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

ADULT = date(2000, 1, 1)
# tipo -> (nascimento, tem username)
VIEWERS = {
    "adult": (ADULT, True),
    "adult_without_username": (ADULT, False),
    "minor": (date(2015, 1, 1), True),
    "no_birth_date": (None, True),
}
VISIBILITIES = ("public", "private")
MEMBERSHIPS = [(None, None), *itertools.product(("active", "pending", "banned"), ROLES)]


def _user_row(birth: date | None, has_username: bool) -> dict:
    uid = uuid4()
    return {
        "id": uid,
        "email": f"{uid.hex}@example.com",
        "password_hash": "x",
        "username": f"u{uid.hex[:20]}" if has_username else None,
        "birth_date": birth,
    }


async def test_pure_and_sql_agree_on_every_combination():
    viewers = {kind: _user_row(*spec) for kind, spec in VIEWERS.items()}
    # Membro ativo e admin de TODAS: o vinculo de outra pessoa nunca pode valer para o visitante.
    other = _user_row(ADULT, True)
    communities, members, cases = [], [], {}
    for visibility, deleted, membership in itertools.product(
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
                "deleted_at": datetime(2026, 12, 1, tzinfo=UTC) if deleted else None,
            }
        )
        cases[cid] = (visibility, deleted, *membership)
        members.append(
            {"community_id": cid, "user_id": other["id"], "role": "admin", "status": "active"}
        )
        member_status, role = membership
        if member_status is not None:
            members += [
                {"community_id": cid, "user_id": v["id"], "role": role, "status": member_status}
                for v in viewers.values()
            ]
    async with SessionLocal() as s:
        await s.execute(insert(User), [*viewers.values(), other])
        await s.execute(insert(Community), communities)
        await s.execute(insert(CommunityMember), members)
        await s.commit()

    checked, visible, mismatches = 0, 0, []
    async with SessionLocal() as s:
        for kind, row in viewers.items():
            viewer = await s.get(User, row["id"])
            seen = set(await s.scalars(select(Community.id).where(visible_communities(viewer))))
            for cid, (visibility, deleted, member_status, role) in cases.items():
                expected = not deleted and can_see_community(
                    visibility=visibility,
                    status=member_status,
                    viewer_participates=can_participate(viewer.birth_date, viewer.username),
                    restricted_minor=is_restricted_minor(viewer.birth_date),
                )
                try:
                    community, membership = await get_visible_community(s, viewer, cid)
                    one = True
                    # Devolve o vinculo do PROPRIO visitante, nunca o do outro membro.
                    got = (membership.status, membership.role) if membership else (None, None)
                    assert community.id == cid and got == (member_status, role)
                    assert membership is None or membership.user_id == viewer.id
                except HTTPException as exc:
                    assert exc.status_code == 404
                    one = False
                checked += 1
                visible += expected
                if (cid in seen, one) != (expected, expected):
                    mismatches.append((kind, visibility, deleted, member_status, role))
    assert not mismatches, mismatches[:10]
    assert checked == len(VIEWERS) * len(cases) == 4 * 2 * 2 * 10
    # Adulto: 7 publicas (tudo menos banido) + 3 privadas; sem username: 3 + 3; menores: 3 cada.
    assert visible == 10 + 6 + 3 + 3
