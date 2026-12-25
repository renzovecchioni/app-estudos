from fastapi import APIRouter, Depends, Response, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.ai import consent, policy, preferences, quota
from estudos.modules.ai.schemas import (
    ConsentIn,
    ConsentOut,
    PreferencesIn,
    PreferencesOut,
    UsageOut,
)

router = APIRouter(prefix="/ai", tags=["ai"])

# Escritas leves de consentimento e preferencias (por IP, em memoria). Sem `ConsentedUser`:
# `/ai/consent`, `/ai/usage` e `/ai/preferences` funcionam sem aceite (Definicoes da Fase 6).
_consent_write = Depends(rate_limit("ai_consent", 20, 60))
_preferences_write = Depends(rate_limit("ai_preferences", 30, 60))


@router.get(
    "/usage", response_model=UsageOut, dependencies=[Depends(rate_limit("ai_usage", 60, 60))]
)
async def get_usage(user: CurrentUser, session: SessionDep):
    """Cotas do usuario. Funciona sem consentimento de IA e sem chave configurada."""
    return await quota.snapshot(session, user)


def _consent_out(user, row) -> ConsentOut:
    return ConsentOut(
        accepted=consent.is_active(row),
        terms_version=row.terms_version if row else None,
        accepted_at=row.accepted_at if row else None,
        revoked_at=row.revoked_at if row else None,
        use_history=bool(row and row.use_history and policy.can_use_history(user)),
        can_use_history=policy.can_use_history(user),
        text_version=consent.CONSENT_VERSION,
        text=consent.CONSENT_TEXT_PT,
    )


@router.get("/consent", response_model=ConsentOut)
async def get_consent(user: CurrentUser, session: SessionDep):
    """Estado do aceite e o texto a mostrar. Nao cria linha."""
    return _consent_out(user, await consent.load(session, user))


@router.put("/consent", response_model=ConsentOut, dependencies=[_consent_write])
async def put_consent(body: ConsentIn, user: CurrentUser, session: SessionDep):
    """Aceita os termos (idempotente). `use_history=true` so para adulto: senao 403."""
    if body.use_history and not policy.can_use_history(user):
        raise consent.history_denied()
    return _consent_out(user, await consent.accept(session, user, use_history=body.use_history))


@router.delete("/consent", status_code=status.HTTP_204_NO_CONTENT, dependencies=[_consent_write])
async def delete_consent(user: CurrentUser, session: SessionDep):
    """Revoga: bloqueia novos usos, desliga o historico e NAO apaga conteudo."""
    await consent.revoke(session, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/preferences", response_model=PreferencesOut)
async def get_preferences(user: CurrentUser, session: SessionDep):
    """Padrao (sem linha) quando o usuario nunca salvou. Nao exige consentimento."""
    return await preferences.get(session, user) or PreferencesOut()


@router.put("/preferences", response_model=PreferencesOut, dependencies=[_preferences_write])
async def put_preferences(body: PreferencesIn, user: CurrentUser, session: SessionDep):
    return await preferences.put(session, user, body)


@router.delete(
    "/preferences", status_code=status.HTTP_204_NO_CONTENT, dependencies=[_preferences_write]
)
async def delete_preferences(user: CurrentUser, session: SessionDep):
    await preferences.reset(session, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
