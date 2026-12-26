"""Consentimento de IA: aceite, revogacao, a trava `ConsentedUser` e o texto do aceite.

Revogar bloqueia novos usos e NAO apaga conteudo (apagar e `DELETE /ai/data`). A linha de
`ai_consents` e unica por usuario; `use_history` guardado so vale com o consentimento ativo e
com `can_use_history(user)`: quem virou menor depois de ligar passa a `false` (ver `load`).

Ativo = aceito, nao revogado e na versao ATUAL do texto: mudar `CONSENT_TEXT_PT` pede
`CONSENT_VERSION` nova, e todos precisam aceitar de novo antes do proximo uso.
"""

from typing import Annotated

from fastapi import Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.ai import policy
from estudos.modules.ai.models import AiConsent
from estudos.modules.users import clock
from estudos.modules.users.models import User

CONSENT_VERSION = "2026-12-26"

CONSENT_TEXT_PT = (
    "Para usar a IA do app, saiba como ela funciona.\n"
    "- O que você envia (perguntas, fotos, PDFs, materiais, textos e o que o app incluir no "
    "contexto) é enviado a um provedor externo de IA (Anthropic) para gerar a resposta.\n"
    "- O áudio de uma aula gravada é transcrito no servidor do app; só o texto transcrito vai ao "
    "provedor externo.\n"
    "- O app não acrescenta por conta própria seu nome, e-mail, data de nascimento, posts, "
    "mensagens nem dados de outras pessoas.\n"
    "- O que você escolhe enviar vai como está ao provedor externo. Uma questão da Rede, um "
    "post salvo como material ou um texto colado podem ter conteúdo escrito por outras pessoas: "
    "confira antes de enviar.\n"
    "- As respostas são geradas por IA e podem conter erros: confira antes de confiar.\n"
    "- Revogar o consentimento bloqueia novos usos da IA e não apaga o que já foi criado. "
    "Apagar seus dados de IA é uma ação separada.\n"
    "- Usar seu histórico de erros no contexto da IA é opcional, só para maiores de 18 anos com "
    "data de nascimento informada, e você pode desligar quando quiser."
)


def consent_required() -> HTTPException:
    return HTTPException(status.HTTP_403_FORBIDDEN, detail={"code": "consent_required"})


def is_active(row: AiConsent | None) -> bool:
    return row is not None and row.revoked_at is None and row.terms_version == CONSENT_VERSION


def effective_use_history(user: User, row: AiConsent | None) -> bool:
    """Uso do historico valido AGORA: consentimento ativo, opcao ligada e usuario adulto.

    Quem le `use_history` para montar contexto usa isto, nunca a coluna crua.
    """
    return is_active(row) and row.use_history and policy.can_use_history(user)


async def get_row(session: AsyncSession, user_id, *, lock: bool = False) -> AiConsent | None:
    query = select(AiConsent).where(AiConsent.user_id == user_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return await session.scalar(query)


async def load(session: AsyncSession, user: User, *, lock: bool = False) -> AiConsent | None:
    """Le a linha e corrige `use_history` de quem virou menor depois de ligar.

    E o UNICO lugar que corrige a coluna: todas as rotas de `/ai/consent` passam por aqui.
    A trava `ConsentedUser` nao grava; quem monta contexto usa `effective_use_history`.
    """
    row = await get_row(session, user.id, lock=lock)
    if row is not None and row.use_history and not policy.can_use_history(user):
        row.use_history = False
    return row


async def accept(session: AsyncSession, user: User, *, use_history: bool) -> AiConsent:
    """Aceita (ou atualiza) de forma idempotente; o chamador ja conferiu a regra de idade."""
    now = clock.utcnow()
    inserted = await session.scalar(
        pg_insert(AiConsent)
        .values(
            user_id=user.id,
            terms_version=CONSENT_VERSION,
            accepted_at=now,
            use_history=use_history,
        )
        .on_conflict_do_nothing(index_elements=[AiConsent.user_id])
        .returning(AiConsent.user_id)
    )
    row = await load(session, user, lock=True)
    if inserted is None:
        # Aceite novo (depois de revogar ou de uma versao antiga) reinicia o horario; repetir o
        # mesmo aceite so atualiza `use_history`.
        if row.revoked_at is not None or row.terms_version != CONSENT_VERSION:
            row.terms_version = CONSENT_VERSION
            row.accepted_at = now
            row.revoked_at = None
        row.use_history = use_history
    return row


async def set_history(session: AsyncSession, user: User, *, use_history: bool) -> AiConsent:
    """Liga ou desliga o historico de um aceite ATIVO; nunca aceita nem reativa (403)."""
    row = await load(session, user, lock=True)
    if not is_active(row):  # revogado por outro aparelho enquanto este pedido chegava
        raise consent_required()
    row.use_history = use_history
    return row


async def revoke(session: AsyncSession, user: User) -> None:
    row = await load(session, user, lock=True)
    if row is None:
        return
    if row.revoked_at is None:
        row.revoked_at = clock.utcnow()
    row.use_history = False


async def require_consent(user: CurrentUser, session: SessionDep) -> User:
    """Trava das rotas de IA: 403 `consent_required` sem aceite ativo. Nao grava nada.

    `DELETE /ai/data` nao passa por aqui: quem revogou precisa conseguir apagar tudo.
    """
    row = await get_row(session, user.id)
    if not is_active(row):
        raise consent_required()
    return user


ConsentedUser = Annotated[User, Depends(require_consent)]


def history_denied() -> HTTPException:
    return HTTPException(status.HTTP_403_FORBIDDEN, detail={"code": "history_not_allowed"})
