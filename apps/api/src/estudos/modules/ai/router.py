from uuid import UUID

from fastapi import APIRouter, Depends, Response, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.ai import (
    consent,
    generation,
    policy,
    preferences,
    quota,
    retention,
    sharing,
    tutor,
)
from estudos.modules.ai.consent import ConsentedUser
from estudos.modules.ai.deps import LLMDep, StorageDep
from estudos.modules.ai.schemas import (
    ConsentHistoryIn,
    ConsentIn,
    ConsentOut,
    ConversationDetail,
    ConversationIn,
    ConversationOut,
    ConversationPage,
    GenerationCreatedOut,
    GenerationDetail,
    GenerationIn,
    GenerationPage,
    GenerationPatch,
    GenerationSavedOut,
    MessageIn,
    PreferencesIn,
    PreferencesOut,
    SaveToSubjectIn,
    SentMessageOut,
    UsageOut,
)
from estudos.modules.materials.schemas import MaterialOut

router = APIRouter(prefix="/ai", tags=["ai"])

# Escritas leves de consentimento e preferencias (por IP, em memoria). Sem `ConsentedUser`:
# `/ai/consent`, `/ai/usage`, `/ai/preferences` e `DELETE /ai/data` funcionam sem aceite: quem
# revogou precisa conseguir apagar tudo.
_consent_write = Depends(rate_limit("ai_consent", 20, 60))
_preferences_write = Depends(rate_limit("ai_preferences", 30, 60))
_data_delete = Depends(rate_limit("ai_data", 10, 60))
_conversation_write = Depends(rate_limit("ai_conversations", 30, 60))
_chat_limit = Depends(rate_limit("ai_chat", 30, 60))
_save_limit = Depends(rate_limit("ai_save", 30, 60))
_generate_limit = Depends(rate_limit("ai_generate", 10, 60))
_generation_write = Depends(rate_limit("ai_generation_write", 30, 60))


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
        use_history=consent.effective_use_history(user, row),
        can_use_history=policy.can_use_history(user),
        text_version=consent.CONSENT_VERSION,
        text=consent.CONSENT_TEXT_PT,
    )


@router.get("/consent", response_model=ConsentOut)
async def get_consent(user: CurrentUser, session: SessionDep):
    """Estado do aceite e o texto a mostrar. Não cria linha."""
    return _consent_out(user, await consent.load(session, user))


@router.put("/consent", response_model=ConsentOut, dependencies=[_consent_write])
async def put_consent(body: ConsentIn, user: CurrentUser, session: SessionDep):
    """Aceita os termos (idempotente). `use_history=true` só para adulto: senão 403."""
    if body.use_history and not policy.can_use_history(user):
        raise consent.history_denied()
    return _consent_out(user, await consent.accept(session, user, use_history=body.use_history))


@router.patch("/consent", response_model=ConsentOut, dependencies=[_consent_write])
async def patch_consent(body: ConsentHistoryIn, user: ConsentedUser, session: SessionDep):
    """Muda só o histórico de um aceite ativo. Uma tela desatualizada não reativa o que foi revogado
    em outro aparelho: aí é 403 `consent_required`."""
    if body.use_history and not policy.can_use_history(user):
        raise consent.history_denied()
    return _consent_out(
        user, await consent.set_history(session, user, use_history=body.use_history)
    )


@router.delete("/consent", status_code=status.HTTP_204_NO_CONTENT, dependencies=[_consent_write])
async def delete_consent(user: CurrentUser, session: SessionDep):
    """Revoga: bloqueia novos usos, desliga o histórico e NÃO apaga conteúdo."""
    await consent.revoke(session, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/preferences", response_model=PreferencesOut)
async def get_preferences(user: CurrentUser, session: SessionDep):
    """Padrão (sem linha) quando o usuário nunca salvou. Não exige consentimento."""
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


@router.delete("/data", status_code=status.HTTP_204_NO_CONTENT, dependencies=[_data_delete])
async def delete_data(user: CurrentUser, session: SessionDep, storage: StorageDep):
    """Apaga conversas, gerações e gravações, com anexos, áudios e transcrições. Não exige
    consentimento ativo. Ficam o que foi salvo ou publicado, as preferências, o consentimento e o
    registro de uso (só números)."""
    await retention.delete_all_ai_data(session, storage, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- tutor ---------------------------------------------------------------------------------


@router.post(
    "/conversations",
    response_model=ConversationOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[_conversation_write],
)
async def create_conversation(body: ConversationIn, user: ConsentedUser, session: SessionDep):
    """Abre uma conversa, opcionalmente sobre uma matéria ou questão. Não chama o modelo."""
    return await tutor.create_conversation(session, user, body)


@router.get("/conversations", response_model=ConversationPage)
async def list_conversations(user: ConsentedUser, session: SessionDep, cursor: str | None = None):
    return await tutor.list_conversations(session, user, cursor)


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_conversation(conversation_id: UUID, user: ConsentedUser, session: SessionDep):
    return await tutor.get_detail(session, user, conversation_id)


@router.delete(
    "/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[_conversation_write],
)
async def delete_conversation(
    conversation_id: UUID, user: ConsentedUser, session: SessionDep, storage: StorageDep
):
    """Apaga a conversa, as mensagens e os arquivos anexados."""
    await tutor.delete_conversation(session, storage, user, conversation_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=SentMessageOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[_chat_limit],
)
async def send_message(
    conversation_id: UUID,
    body: MessageIn,
    user: ConsentedUser,
    session: SessionDep,
    storage: StorageDep,
    llm: LLMDep,
):
    """Envia a mensagem e devolve a resposta inteira da IA (sem streaming)."""
    return await tutor.send_message(session, storage, llm, user, conversation_id, body)


# --- compartilhar --------------------------------------------------------------------------


@router.post(
    "/messages/{ai_message_id}/save-to-subject",
    response_model=MaterialOut,
    dependencies=[_save_limit],
)
async def save_message_to_subject(
    ai_message_id: UUID, body: SaveToSubjectIn, user: ConsentedUser, session: SessionDep
):
    """Salva a resposta do assistente como nota da matéria, com o selo de IA. Uma vez por matéria
    (409). Não chama o modelo e não conta como estudo."""
    return await sharing.save_to_subject(session, user, ai_message_id, body.subject_id, body.title)


# --- geração de material -------------------------------------------------------------------


@router.post(
    "/generations",
    response_model=GenerationCreatedOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[_generate_limit],
)
async def create_generation(
    body: GenerationIn, user: ConsentedUser, session: SessionDep, _llm: LLMDep
):
    """Reserva a cota e põe o pedido na fila. Acompanhe por `GET /ai/generations/{id}`."""
    # `_llm` só confere se há provedor (503, depois do 401 e do 403): quem o chama é o worker.
    return await generation.create(session, user, body)


@router.get("/generations", response_model=GenerationPage)
async def list_generations(user: ConsentedUser, session: SessionDep, cursor: str | None = None):
    return await generation.list_generations(session, user, cursor)


@router.get("/generations/{generation_id}", response_model=GenerationDetail)
async def get_generation(generation_id: UUID, user: ConsentedUser, session: SessionDep):
    return await generation.get_detail(session, user, generation_id)


@router.patch(
    "/generations/{generation_id}",
    response_model=GenerationDetail,
    dependencies=[_generation_write],
)
async def edit_generation(
    generation_id: UUID, body: GenerationPatch, user: ConsentedUser, session: SessionDep
):
    """Edita o rascunho pronto. O resultado precisa seguir o formato do tipo (422)."""
    return await generation.edit(session, user, generation_id, body.result)


@router.post(
    "/generations/{generation_id}/save",
    response_model=GenerationSavedOut,
    dependencies=[_save_limit],
)
async def save_generation(
    generation_id: UUID, body: SaveToSubjectIn, user: ConsentedUser, session: SessionDep
):
    """Salva o rascunho na matéria com o selo de IA, uma vez só (409). Não conta como estudo."""
    return await generation.save(session, user, generation_id, body)


@router.delete(
    "/generations/{generation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[_generation_write],
)
async def delete_generation(generation_id: UUID, user: ConsentedUser, session: SessionDep):
    """Apaga o rascunho; em andamento, cancela. O que já foi salvo na matéria fica."""
    await generation.remove(session, user, generation_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
