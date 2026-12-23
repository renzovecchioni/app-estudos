"""Regras puras da Rede: participacao, audiencia, seguir, ranking do feed e cursor."""

import base64
from datetime import UTC, date, datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.profiles.policy import (
    can_follow,
    can_participate,
    can_publish,
    can_view_post,
    can_view_profile,
    effective_audience,
)
from estudos.modules.social.ranking import FeedCandidate, feed_score, rank

TODAY = date(2026, 12, 21)


# ---------- participar e publicar ----------


@pytest.mark.parametrize(
    ("birth", "username", "esperado"),
    [
        (date(2009, 12, 22), "ana", False),  # 17 anos e 364 dias
        (date(2008, 12, 21), "ana", True),  # 18 anos hoje
        (None, "ana", False),  # sem data = menor restrito
        (date(1990, 1, 1), None, False),  # sem username
        (date(1990, 1, 1), "ana", True),
    ],
)
def test_can_participate(birth, username, esperado):
    assert can_participate(birth, username, today=TODAY) is esperado


@pytest.mark.parametrize(
    ("visibility", "esperado"),
    [("private", False), ("followers", True), ("public", True)],
)
def test_can_publish_exige_perfil_nao_privado(visibility, esperado):
    assert can_publish(date(1990, 1, 1), "ana", visibility, today=TODAY) is esperado


def test_can_publish_falso_para_menor_mesmo_com_perfil_publico():
    assert can_publish(date(2012, 1, 1), "ana", "public", today=TODAY) is False
    assert can_publish(None, "ana", "public", today=TODAY) is False
    assert can_publish(date(1990, 1, 1), None, "public", today=TODAY) is False


# ---------- audiencia efetiva ----------


@pytest.mark.parametrize(
    ("post", "perfil", "esperado"),
    [
        ("public", "public", "public"),
        ("public", "followers", "followers"),
        ("public", "private", "none"),
        ("followers", "public", "followers"),
        ("followers", "followers", "followers"),
        ("followers", "private", "none"),
    ],
)
def test_effective_audience(post, perfil, esperado):
    assert effective_audience(post, perfil) == esperado


# ---------- ver post ----------


def _view(**over):
    base = dict(
        is_author=False,
        audience="public",
        follows_accepted=False,
        viewer_participates=True,
        blocked=False,
        hidden=False,
        deleted=False,
    )
    base.update(over)
    return can_view_post(**base)


def test_post_publico_visivel_para_qualquer_um():
    assert _view() is True


def test_post_followers_so_com_seguidor_aceito():
    assert _view(audience="followers") is False
    assert _view(audience="followers", follows_accepted=True) is True


def test_post_none_so_o_autor_ve():
    assert _view(audience="none") is False
    assert _view(audience="none", follows_accepted=True) is False
    assert _view(audience="none", is_author=True) is True


def test_autor_ve_post_oculto_mas_outros_nao():
    assert _view(is_author=True, hidden=True) is True
    assert _view(hidden=True) is False
    assert _view(hidden=True, audience="followers", follows_accepted=True) is False


def test_post_apagado_ninguem_ve_nem_o_autor():
    assert _view(is_author=True, deleted=True) is False
    assert _view(deleted=True) is False
    assert _view(deleted=True, hidden=True, is_author=True) is False


def test_quem_nao_participa_so_ve_publico_e_o_proprio():
    """Menor restrito (ou sem username) nao le post so para seguidores, mesmo com vinculo."""
    assert _view(audience="followers", follows_accepted=True, viewer_participates=False) is False
    assert _view(viewer_participates=False) is True
    assert _view(audience="none", is_author=True, viewer_participates=False) is True
    assert (
        _view(
            audience="followers", is_author=True, follows_accepted=False, viewer_participates=False
        )
        is True
    )


def test_bloqueado_nunca_ve():
    assert _view(blocked=True) is False
    assert _view(blocked=True, audience="followers", follows_accepted=True) is False


def test_todas_as_combinacoes_seguem_a_regra():
    """Tabela completa das 6 flags + audiencia, contra a regra escrita de outro jeito."""
    import itertools

    for aud, author, follows, participates, blocked, hidden, deleted in itertools.product(
        ["public", "followers", "none"], *[[False, True]] * 6
    ):
        if deleted:
            esperado = False
        elif author:
            esperado = True
        elif blocked or hidden or aud == "none":
            esperado = False
        else:
            esperado = aud == "public" or (follows and participates)
        got = can_view_post(
            is_author=author,
            audience=aud,
            follows_accepted=follows,
            viewer_participates=participates,
            blocked=blocked,
            hidden=hidden,
            deleted=deleted,
        )
        assert got is esperado, (aud, author, follows, participates, blocked, hidden, deleted)


# ---------- seguir ----------


def _follow(**over):
    base = dict(
        target_visibility="public",
        target_has_username=True,
        target_is_minor=False,
        follower_can_participate=True,
        blocked=False,
        is_self=False,
    )
    base.update(over)
    return can_follow(**base)


def test_follow_publico_aceito_e_followers_pendente():
    assert _follow() == "accepted"
    assert _follow(target_visibility="followers") == "pending"


@pytest.mark.parametrize(
    "over",
    [
        {"target_visibility": "private"},
        {"target_is_minor": True},
        {"target_has_username": False},
        {"blocked": True},
        {"is_self": True},
        {"follower_can_participate": False},
    ],
)
def test_follow_negado(over):
    assert _follow(**over) is None


# ---------- ver perfil ----------


@pytest.mark.parametrize(
    ("is_self", "visibility", "blocked", "esperado"),
    [
        (True, "private", False, True),
        (True, "public", True, True),
        (False, "private", False, False),
        (False, "public", False, True),
        (False, "followers", False, True),
        (False, "public", True, False),
    ],
)
def test_can_view_profile(is_self, visibility, blocked, esperado):
    got = can_view_profile(is_self=is_self, profile_visibility=visibility, blocked=blocked)
    assert got is esperado


# ---------- ranking ----------


def test_feed_score_recencia():
    assert feed_score(0, False, False, 0, 0) == pytest.approx(10)
    assert feed_score(24, False, False, 0, 0) == pytest.approx(5)
    assert feed_score(48, False, False, 0, 0) == 0
    assert feed_score(500, False, False, 0, 0) == 0


def test_feed_score_bonus():
    base = feed_score(48, False, False, 0, 0)
    assert feed_score(48, True, False, 0, 0) == base + 5
    assert feed_score(48, False, True, 0, 0) == base + 3
    assert feed_score(48, False, False, 2, 1) == pytest.approx(2.0)  # 0,5*2 + 1*1


def test_feed_score_engajamento_limitado_a_5():
    assert feed_score(48, False, False, 100, 100) == 5
    assert feed_score(0, True, True, 100, 100) == pytest.approx(10 + 5 + 3 + 5)


def _cand(created_at, **over):
    base = dict(
        id=uuid4(),
        created_at=created_at,
        age_hours=0.0,
        subject_match=False,
        author_followed=False,
        supports=0,
        comments=0,
    )
    base.update(over)
    return FeedCandidate(**base)


def test_rank_ordena_por_pontuacao():
    now = datetime(2026, 12, 21, tzinfo=UTC)
    velho_seguido = _cand(now - timedelta(hours=40), age_hours=40, author_followed=True)
    novo = _cand(now, age_hours=0)
    ordem = rank([velho_seguido, novo])
    assert ordem == [novo, velho_seguido]  # 10 > 1,67 + 3


def test_rank_desempata_pelo_mais_novo():
    now = datetime(2026, 12, 21, tzinfo=UTC)
    # mesmos pontos (recencia zerada, mesmo bonus), datas diferentes
    a = _cand(now - timedelta(hours=60), age_hours=60, subject_match=True)
    b = _cand(now - timedelta(hours=50), age_hours=50, subject_match=True)
    assert rank([a, b]) == [b, a]
    assert rank([b, a]) == [b, a]


# ---------- cursor ----------


def test_cursor_ida_e_volta():
    ts = datetime(2026, 12, 21, 10, 30, 15, 123456, tzinfo=UTC)
    uid = uuid4()
    cursor = encode_cursor(ts, uid)
    assert "=" not in cursor and "|" not in cursor
    assert decode_cursor(cursor) == (ts, uid)


@pytest.mark.parametrize(
    "cursor",
    [
        "isto nao e um cursor",
        base64.urlsafe_b64encode(b"\xff\xfe\x00lixo").decode(),
        base64.urlsafe_b64encode(b"2026-12-21T10:00:00+00:00|nao-e-uuid").decode(),
        base64.urlsafe_b64encode(b"sem-separador").decode(),
        "",
    ],
)
def test_cursor_invalido_da_422(cursor):
    with pytest.raises(HTTPException) as exc:
        decode_cursor(cursor)
    assert exc.value.status_code == 422
    assert exc.value.detail == "Cursor invalido"


def test_cursor_decodifica_uuid_tipado():
    ts = datetime(2026, 1, 1, tzinfo=UTC)
    _, uid = decode_cursor(encode_cursor(ts, UUID(int=7)))
    assert isinstance(uid, UUID)


def _crafted(texto: str) -> str:
    return base64.urlsafe_b64encode(texto.encode()).decode().rstrip("=")


@pytest.mark.parametrize(
    "created_at",
    ["2026-12-21T10:00:00", "2026-12-21"],  # sem fuso: datetime ingenuo e so data
)
def test_cursor_sem_fuso_da_422(created_at):
    with pytest.raises(HTTPException) as exc:
        decode_cursor(_crafted(f"{created_at}|{uuid4()}"))
    assert exc.value.status_code == 422
    assert exc.value.detail == "Cursor invalido"


def test_encode_cursor_recusa_data_sem_fuso():
    with pytest.raises(ValueError):
        encode_cursor(datetime(2026, 12, 21, 10, 0, 0), uuid4())


def test_cursor_ida_e_volta_com_fuso_nao_utc():
    ts = datetime(2026, 12, 21, 10, 30, tzinfo=timezone(timedelta(hours=-3)))
    uid = uuid4()
    got_ts, got_uid = decode_cursor(encode_cursor(ts, uid))
    assert got_ts == ts and got_ts.tzinfo is not None
    assert got_uid == uid


@pytest.mark.parametrize(
    "created_at",
    ["0001-01-01T00:00:00+05:00", "9999-12-31T23:59:59-23:59"],  # estouram ao converter para UTC
)
def test_cursor_com_data_fora_do_intervalo_da_422(created_at):
    with pytest.raises(HTTPException) as exc:
        decode_cursor(_crafted(f"{created_at}|{uuid4()}"))
    assert exc.value.status_code == 422
    assert exc.value.detail == "Cursor invalido"


def test_cursor_decodificado_vem_normalizado_em_utc():
    ts = datetime(2026, 12, 21, 10, 30, tzinfo=timezone(timedelta(hours=-3)))
    got_ts, _ = decode_cursor(encode_cursor(ts, uuid4()))
    assert got_ts.utcoffset() == timedelta(0)
    assert got_ts == ts
