"""Tabelas-verdade das regras puras de comunidade, canal, mensagem, papel e convite."""

from itertools import product

import pytest

from estudos.modules.communities import policy
from estudos.modules.communities.policy import (
    can_administer,
    can_change_role,
    can_invite,
    can_join,
    can_moderate,
    can_read_channel,
    can_read_message,
    can_remove_member,
    can_see_community,
    can_send_image,
    can_write_channel,
)

VISIBILITIES = ("public", "private")
STATUSES = ("active", "pending", "banned", None)
ROLES_OR_NONE = ("admin", "moderator", "member", None)
BOOLS = (True, False)


# ---------- constantes ----------


def test_constantes_seguem_as_definicoes():
    assert policy.CATEGORIES == (
        "enem",
        "vestibular",
        "concurso",
        "faculdade",
        "escola",
        "idiomas",
        "tecnologia",
        "outro",
    )
    assert policy.REACTION_CODES == ("like", "heart", "laugh", "party", "think", "check")
    assert policy.ROLES == ("admin", "moderator", "member")
    assert policy.MAX_OWNED == 10
    assert policy.MAX_MEMBERSHIPS == 50
    assert policy.MAX_CHANNELS == 20
    assert policy.MAX_PENDING_INVITES == 100
    assert policy.MAX_MESSAGES_PER_DAY == 500
    assert policy.MAX_ATTACHMENTS == 4
    assert policy.BODY_MAX == 2000


# ---------- ver a comunidade ----------

# (visibilidade, estado, participa, menor restrito); o que nao esta aqui e falso.
SEES_COMMUNITY = {
    ("public", "active", True, False),
    ("public", "active", False, False),  # perdeu o username, mas continua membro
    ("public", "pending", True, False),
    ("public", None, True, False),
    ("private", "active", True, False),
    ("private", "active", False, False),
    ("private", "active", False, True),  # menor convidado
    ("private", "active", True, True),  # combinacao que nao ocorre; a regra e so ser membro
}


@pytest.mark.parametrize("caso", list(product(VISIBILITIES, STATUSES, BOOLS, BOOLS)))
def test_can_see_community_tabela_completa(caso):
    visibility, status, participates, minor = caso
    resultado = can_see_community(
        visibility=visibility,
        status=status,
        viewer_participates=participates,
        restricted_minor=minor,
    )
    assert resultado is (caso in SEES_COMMUNITY)


# ---------- entrar ----------

# (politica, estado) para adulto que participa, em comunidade publica.
JOIN_PUBLIC = {
    ("open", None): "active",
    ("open", "pending"): "active",
    ("open", "active"): "active",
    ("open", "banned"): "deny",
    ("approval", None): "pending",
    ("approval", "pending"): "pending",
    ("approval", "active"): "active",  # entrar de novo nao rebaixa quem ja e membro
    ("approval", "banned"): "deny",
    ("invite", None): "deny",
    ("invite", "pending"): "deny",
    ("invite", "active"): "active",
    ("invite", "banned"): "deny",
}


@pytest.mark.parametrize(("chave", "esperado"), list(JOIN_PUBLIC.items()))
def test_can_join_publica_para_quem_participa(chave, esperado):
    join_policy, status = chave
    assert (
        can_join(
            visibility="public",
            join_policy=join_policy,
            status=status,
            viewer_participates=True,
            restricted_minor=False,
        )
        == esperado
    )


@pytest.mark.parametrize("join_policy", ["open", "approval", "invite"])
@pytest.mark.parametrize("status", STATUSES)
@pytest.mark.parametrize(
    ("visibility", "participates", "minor"),
    [
        ("public", False, False),
        ("public", False, True),
        ("public", True, True),
        ("private", True, False),
        ("private", False, False),
        ("private", False, True),
        ("private", True, True),
    ],
)
def test_can_join_nega_privada_menor_e_quem_nao_participa(
    join_policy, status, visibility, participates, minor
):
    assert (
        can_join(
            visibility=visibility,
            join_policy=join_policy,
            status=status,
            viewer_participates=participates,
            restricted_minor=minor,
        )
        == "deny"
    )


# ---------- ler e escrever em canal ----------

# ator: (estado, papel, participa, menor restrito)
ACTORS = {
    "admin": ("active", "admin", True, False),
    "moderador": ("active", "moderator", True, False),
    "membro": ("active", "member", True, False),
    "membro_sem_username": ("active", "member", False, False),
    "admin_sem_username": ("active", "admin", False, False),
    "menor_membro": ("active", "member", False, True),
    "menor_admin": ("active", "admin", False, True),
    "pendente": ("pending", "member", True, False),
    "banido": ("banned", "member", True, False),
    "ex_admin_banido": ("banned", "admin", True, False),
    "nao_membro_participa": (None, None, True, False),
    "nao_membro_nao_participa": (None, None, False, False),
    "nao_membro_menor": (None, None, False, True),
}

RW, R, NADA = (True, True), (True, False), (False, False)

# (canal publico, canal privado fora dele, canal privado dentro dele) -> (le, escreve)
CHANNEL_TABLE = {
    "public": {
        "admin": (RW, RW, RW),
        "moderador": (RW, NADA, RW),
        "membro": (RW, NADA, RW),
        "membro_sem_username": (R, NADA, R),
        "admin_sem_username": (R, R, R),
        "menor_membro": (NADA, NADA, NADA),
        "menor_admin": (NADA, NADA, NADA),
        "pendente": (R, NADA, NADA),
        "banido": (NADA, NADA, NADA),
        "ex_admin_banido": (NADA, NADA, NADA),
        "nao_membro_participa": (R, NADA, NADA),
        "nao_membro_nao_participa": (NADA, NADA, NADA),
        "nao_membro_menor": (NADA, NADA, NADA),
    },
    "private": {
        "admin": (RW, RW, RW),
        "moderador": (RW, NADA, RW),
        "membro": (RW, NADA, RW),
        "membro_sem_username": (RW, NADA, RW),
        "admin_sem_username": (RW, RW, RW),
        "menor_membro": (RW, NADA, RW),
        "menor_admin": (RW, RW, RW),
        "pendente": (NADA, NADA, NADA),
        "banido": (NADA, NADA, NADA),
        "ex_admin_banido": (NADA, NADA, NADA),
        "nao_membro_participa": (NADA, NADA, NADA),
        "nao_membro_nao_participa": (NADA, NADA, NADA),
        "nao_membro_menor": (NADA, NADA, NADA),
    },
}

CHANNEL_CASES = [
    pytest.param(
        visibility,
        ACTORS[ator],
        canal,
        in_channel,
        esperado,
        id=f"{visibility}-{ator}-canal_{canal}-{'dentro' if in_channel else 'fora'}",
    )
    for visibility, linhas in CHANNEL_TABLE.items()
    for ator, (publico, privado_fora, privado_dentro) in linhas.items()
    for canal, in_channel, esperado in (
        ("public", False, publico),
        ("public", True, publico),  # vinculo de canal nao muda nada em canal publico
        ("private", False, privado_fora),
        ("private", True, privado_dentro),
    )
]


@pytest.mark.parametrize(
    ("visibility", "ator", "canal", "in_channel", "esperado"),
    CHANNEL_CASES,
)
def test_ler_e_escrever_em_canal_por_ator(visibility, ator, canal, in_channel, esperado):
    status, role, participates, minor = ator
    args = dict(
        visibility=visibility,
        status=status,
        role=role,
        channel_visibility=canal,
        in_channel=in_channel,
        viewer_participates=participates,
        restricted_minor=minor,
    )
    assert (can_read_channel(**args), can_write_channel(**args)) == esperado


def test_invariantes_de_canal_em_todas_as_combinacoes():
    """Inclui combinacoes que o banco nao produz (papel sem vinculo, menor que participa)."""
    for visibility, status, role, canal, in_channel, participates, minor in product(
        VISIBILITIES, STATUSES, ROLES_OR_NONE, VISIBILITIES, BOOLS, BOOLS, BOOLS
    ):
        args = dict(
            visibility=visibility,
            status=status,
            role=role,
            channel_visibility=canal,
            in_channel=in_channel,
            viewer_participates=participates,
            restricted_minor=minor,
        )
        le, escreve = can_read_channel(**args), can_write_channel(**args)
        assert isinstance(le, bool) and isinstance(escreve, bool), args
        if escreve:
            assert le and status == "active", args
        if le:
            assert can_see_community(
                visibility=visibility,
                status=status,
                viewer_participates=participates,
                restricted_minor=minor,
            ), args
        if status != "active" and "private" in (visibility, canal):
            assert not le, args
        if minor and visibility == "public":
            assert not le, args


# ---------- ler mensagem ----------


@pytest.mark.parametrize(
    "caso", list(product(BOOLS, BOOLS, BOOLS, BOOLS, BOOLS, VISIBILITIES, BOOLS))
)
def test_can_read_message_tabela_completa(caso):
    readable, is_author, hidden, deleted, blocked, visibility, adult = caso
    # Sobre canal legivel e mensagem nao apagada: o autor sempre; os outros so nestes casos.
    outros_leem = {
        (False, False, "public", True),
        (False, False, "private", True),
        (False, False, "private", False),
    }
    esperado = (readable, deleted) == (True, False) and (
        is_author or (hidden, blocked, visibility, adult) in outros_leem
    )
    resultado = can_read_message(
        channel_readable=readable,
        is_author=is_author,
        hidden=hidden,
        deleted=deleted,
        blocked=blocked,
        community_visibility=visibility,
        author_is_adult=adult,
    )
    assert resultado is esperado


@pytest.mark.parametrize(
    ("mudanca", "esperado"),
    [
        ({}, True),
        ({"hidden": True}, False),
        ({"hidden": True, "is_author": True}, True),
        ({"deleted": True, "is_author": True}, False),
        ({"blocked": True}, False),
        ({"author_is_adult": False}, False),
        ({"author_is_adult": False, "community_visibility": "private"}, True),
        ({"author_is_adult": False, "is_author": True}, True),
        ({"channel_readable": False, "is_author": True}, False),
    ],
)
def test_can_read_message_casos_nomeados(mudanca, esperado):
    base = dict(
        channel_readable=True,
        is_author=False,
        hidden=False,
        deleted=False,
        blocked=False,
        community_visibility="public",
        author_is_adult=True,
    )
    assert can_read_message(**(base | mudanca)) is esperado


# ---------- papeis ----------


@pytest.mark.parametrize(
    ("actor", "target", "new"), list(product(policy.ROLES, policy.ROLES, policy.ROLES))
)
def test_so_admin_muda_papel(actor, target, new):
    assert can_change_role(actor_role=actor, target_role=target, new_role=new) is (actor == "admin")


@pytest.mark.parametrize(
    ("actor", "target", "new"), list(product(policy.ROLES, policy.ROLES, policy.ROLES))
)
def test_ninguem_muda_o_proprio_papel(actor, target, new):
    assert (
        can_change_role(actor_role=actor, target_role=target, new_role=new, is_self=True) is False
    )


@pytest.mark.parametrize(
    ("actor", "target", "new"),
    [("admin", "member", "owner"), ("admin", "owner", "member"), ("owner", "member", "admin")],
)
def test_papel_desconhecido_nao_muda(actor, target, new):
    assert can_change_role(actor_role=actor, target_role=target, new_role=new) is False


REMOVES = {
    ("admin", "admin"),
    ("admin", "moderator"),
    ("admin", "member"),
    ("moderator", "member"),
}


@pytest.mark.parametrize(("actor", "target"), list(product(policy.ROLES, policy.ROLES)))
def test_can_remove_member_segue_a_hierarquia(actor, target):
    assert can_remove_member(actor_role=actor, target_role=target) is ((actor, target) in REMOVES)
    assert can_remove_member(actor_role=actor, target_role=target, is_self=True) is False


def test_papel_desconhecido_nao_remove_nem_e_removido():
    assert can_remove_member(actor_role="owner", target_role="member") is False
    assert can_remove_member(actor_role="admin", target_role="owner") is False


@pytest.mark.parametrize(
    ("role", "modera", "administra"),
    [
        ("admin", True, True),
        ("moderator", True, False),
        ("member", False, False),
        (None, False, False),
    ],
)
def test_can_moderate_e_can_administer(role, modera, administra):
    assert can_moderate(role=role) is modera
    assert can_administer(role=role) is administra


# ---------- imagem e convite ----------


def test_menor_restrito_nao_envia_imagem():
    assert can_send_image(restricted_minor=True) is False
    assert can_send_image(restricted_minor=False) is True


@pytest.mark.parametrize(
    ("inviter", "minor", "visibility"), list(product(ROLES_OR_NONE, BOOLS, VISIBILITIES))
)
def test_can_invite_tabela_completa(inviter, minor, visibility):
    esperado = inviter in ("admin", "moderator") and (minor, visibility) != (True, "public")
    assert (
        can_invite(
            inviter_role=inviter, invitee_restricted_minor=minor, community_visibility=visibility
        )
        is esperado
    )
