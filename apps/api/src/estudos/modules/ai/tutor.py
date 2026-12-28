"""Tutor: conversas privadas do usuário e o envio de uma mensagem ao modelo.

Com `client_id`, repetir um envio devolve a troca já gravada (procurada antes de tudo) ou, enquanto
a primeira chamada está no provedor, 409 `in_progress`. O que falhou pode ser repetido.

Sem troca gravada, `send_message` segue sempre esta ordem:
1. valida no banco e encerra a transação;
2. lê os anexos e extrai os PDFs, sem conexão (`_read_sources`);
3. em outra transação, confere tudo de novo e monta o contexto e o pedido;
4. `quota.reserve`, que faz commit e devolve a conexão ao pool;
5. chama o provedor, sem transação, conexão nem trava;
6. em uma transação nova, trava a conversa e os arquivos, grava as duas mensagens, os vínculos
   de anexo e o acerto da cota.

Ordem das travas (envio e exclusão): conversa, arquivos por id, uso de IA.

Conversar não cria tentativa, erro, revisão nem atividade. Nenhum conteúdo vai para log.

Limites conhecidos:
- O teto de mensagens é conferido antes da chamada. Envios simultâneos na mesma conversa podem
  passar dele por poucas mensagens: a resposta já paga não é descartada.
- O processo que morre durante a chamada deixa a reserva aberta até o prazo de `quota`.
"""

import logging
import re
from collections.abc import Sequence
from datetime import timedelta
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.storage import Storage
from estudos.modules.ai import consent, preferences, quota
from estudos.modules.ai.attachments import (
    AttachmentError,
    LoadedAttachments,
    attachment_http,
    check_attachments,
    material_pdf_text,
    read_attachments,
)
from estudos.modules.ai.context import TRUNCATION_NOTE, ContextBundle, build_context, source_labels
from estudos.modules.ai.deps import provider_errors_to_http
from estudos.modules.ai.models import AiConversation, AiMessage, AiMessageFile, AiUsage
from estudos.modules.ai.prompts import neutralize, tutor_system, wrap_material
from estudos.modules.ai.providers.base import (
    LLMBlock,
    LLMMessage,
    LLMProvider,
    LLMRequest,
    LLMResult,
    ProviderError,
    ProviderRefused,
    ProviderUsage,
)
from estudos.modules.ai.schemas import (
    ChatUsageOut,
    ConversationDetail,
    ConversationIn,
    ConversationOut,
    ConversationPage,
    MessageFileOut,
    MessageIn,
    MessageOut,
    SentMessageOut,
)
from estudos.modules.ai.tiers import tier_for
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users import clock
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

TASK = "tutor"
USAGE_REF = "ai_conversation"  # `ai_usage.ref_type`
MAX_CONVERSATIONS = 200
MAX_MESSAGES = 100
HISTORY_MESSAGES = 12
MAX_TOKENS = 1500
MAX_TOKENS_HINT = 400
TITLE_CHARS = 60
PAGE_SIZE = 20

# Só nestes modos o aluno pediu a resolução de propósito.
_REVEAL_MODES = ("explain", "steps")
_NEW_TITLE = "Nova conversa"
_ATTACHMENT_TITLE = "Conversa com anexo"
_NO_TEXT = "(Mensagem sem texto: veja o anexo.)"
_OLD_ATTACHMENT = "(O aluno enviou um anexo nesta mensagem; ele não é reenviado.)"

# O Postgres recusa NUL e surrogates soltos; os outros controles não têm uso em texto puro.
_INVALID = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]")


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "Conversa não encontrada")


# --- conversas -----------------------------------------------------------------------------


async def _get_conversation(
    session: AsyncSession, user_id: UUID, conversation_id: UUID, *, lock: bool = False
) -> AiConversation | None:
    query = select(AiConversation).where(
        AiConversation.id == conversation_id, AiConversation.user_id == user_id
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return await session.scalar(query)


async def create_conversation(
    session: AsyncSession, user: User, body: ConversationIn
) -> AiConversation:
    # O próprio contexto diz se o usuário vê a matéria e a questão e se uma é da outra (404).
    await build_context(
        session,
        user,
        subject_id=body.subject_id,
        topic_id=None,
        question_id=body.question_id,
        material_ids=[],
        reveal_official_solution=False,
        use_history=False,
        preferences=None,
    )
    # Uma criação por vez por usuário até o commit: a contagem abaixo já vê a anterior.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtext("ai_conversations"), func.hashtext(str(user.id))
            )
        )
    )
    total = await session.scalar(
        select(func.count()).select_from(AiConversation).where(AiConversation.user_id == user.id)
    )
    if total >= MAX_CONVERSATIONS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Você chegou ao limite de {MAX_CONVERSATIONS} conversas. Apague uma para continuar.",
        )
    now = clock.utcnow()
    conversation = AiConversation(
        user_id=user.id,
        subject_id=body.subject_id,
        question_id=body.question_id,
        title=_NEW_TITLE,
        message_count=0,
        created_at=now,
        updated_at=now,
    )
    session.add(conversation)
    await session.flush()
    return conversation


async def list_conversations(
    session: AsyncSession, user: User, cursor: str | None
) -> ConversationPage:
    """Da usada mais recentemente à mais antiga."""
    query = select(AiConversation).where(AiConversation.user_id == user.id)
    if cursor is not None:
        query = query.where(
            tuple_(AiConversation.updated_at, AiConversation.id) < tuple_(*decode_cursor(cursor))
        )
    query = query.order_by(AiConversation.updated_at.desc(), AiConversation.id.desc())
    rows = list(await session.scalars(query.limit(PAGE_SIZE + 1)))
    page = rows[:PAGE_SIZE]
    return ConversationPage(
        items=[ConversationOut.model_validate(row) for row in page],
        next_cursor=(
            encode_cursor(page[-1].updated_at, page[-1].id) if len(rows) > PAGE_SIZE else None
        ),
    )


def _message_out(message: AiMessage, files: Sequence[File]) -> MessageOut:
    return MessageOut(
        id=message.id,
        role=message.role,
        content=message.content,
        mode=message.mode,
        hint_level=message.hint_level,
        ai_generated=message.role == "assistant",
        model=message.model,
        files=[MessageFileOut(id=file.id, mime=file.mime) for file in files],
        client_id=message.client_id,
        created_at=message.created_at,
    )


async def get_detail(
    session: AsyncSession, user: User, conversation_id: UUID
) -> ConversationDetail:
    conversation = await _get_conversation(session, user.id, conversation_id)
    if conversation is None:
        raise _not_found()
    messages = await session.scalars(
        select(AiMessage)
        .where(AiMessage.conversation_id == conversation.id)
        .order_by(AiMessage.created_at, AiMessage.id)
    )
    files: dict[UUID, list[File]] = {}
    for message_id, file in await session.execute(
        select(AiMessageFile.message_id, File)
        .join(File, File.id == AiMessageFile.file_id)
        .join(AiMessage, AiMessage.id == AiMessageFile.message_id)
        .where(AiMessage.conversation_id == conversation.id)
        .order_by(AiMessageFile.message_id, AiMessageFile.position)
    ):
        files.setdefault(message_id, []).append(file)
    return ConversationDetail(
        **ConversationOut.model_validate(conversation).model_dump(),
        messages=[_message_out(message, files.get(message.id, [])) for message in messages],
    )


async def _forget_usage_ref(session: AsyncSession, user_id: UUID, conversation_id: UUID) -> None:
    """O uso de IA fica (só números), sem apontar para a conversa apagada."""
    await session.execute(
        update(AiUsage)
        .where(
            AiUsage.user_id == user_id,
            AiUsage.ref_type == USAGE_REF,
            AiUsage.ref_id == conversation_id,
        )
        .values(ref_id=None)
        .execution_options(synchronize_session=False)
    )


async def delete_conversation(
    session: AsyncSession, storage: Storage, user: User, conversation_id: UUID
) -> None:
    """Apaga mensagens, linhas de arquivo e, depois do commit, os bytes (melhor esforço)."""
    conversation = await _get_conversation(session, user.id, conversation_id, lock=True)
    if conversation is None:
        raise _not_found()
    file_ids = list(
        await session.scalars(
            select(AiMessageFile.file_id)
            .join(AiMessage, AiMessage.id == AiMessageFile.message_id)
            .where(AiMessage.conversation_id == conversation.id)
        )
    )
    await session.scalars(
        select(File.id).where(File.id.in_(file_ids)).order_by(File.id).with_for_update()
    )
    await _forget_usage_ref(session, user.id, conversation.id)
    # As mensagens e os vínculos saem em cascata no banco.
    await session.execute(delete(AiConversation).where(AiConversation.id == conversation.id))
    # Um arquivo tem um uso só; `in_use` é defesa caso outro lugar ainda aponte para ele.
    orphans = (
        await session.execute(
            select(File.id, File.storage_key).where(File.id.in_(file_ids), ~in_use())
        )
    ).all()
    await session.execute(delete(File).where(File.id.in_([row.id for row in orphans])))
    await session.commit()
    for file_id, key in orphans:
        try:
            await storage.delete(key)
        except Exception:  # a exclusão já valeu; bytes órfãos são limite conhecido (ADR 0006)
            log.warning("bytes de anexo do tutor nao apagados: file=%s", file_id)


# --- montagem do pedido --------------------------------------------------------------------


async def _is_catalog_question(session: AsyncSession, question_id: UUID | None) -> bool:
    """Só questão do banco compartilhado tem solução "oficial"; a própria, não."""
    if question_id is None:
        return False
    found = await session.scalar(
        select(Question.id)
        .join(Topic, Topic.id == Question.topic_id)
        .join(Subject, Subject.id == Topic.subject_id)
        .where(
            Question.id == question_id,
            Question.created_by.is_(None),
            Subject.owner_id.is_(None),
        )
    )
    return found is not None


async def _history(session: AsyncSession, conversation_id: UUID) -> list[LLMMessage]:
    """As últimas mensagens, da mais antiga à mais nova. Só texto: anexos não são reenviados."""
    rows = list(
        await session.scalars(
            select(AiMessage)
            .where(AiMessage.conversation_id == conversation_id)
            .order_by(AiMessage.created_at.desc(), AiMessage.id.desc())
            .limit(HISTORY_MESSAGES)
        )
    )[::-1]
    with_files = set(
        await session.scalars(
            select(AiMessageFile.message_id).where(
                AiMessageFile.message_id.in_([row.id for row in rows])
            )
        )
    )
    messages = []
    for row in rows:
        parts = [neutralize(row.content).strip()]
        if row.id in with_files:
            parts.append(_OLD_ATTACHMENT)
        # A API recusa bloco vazio (mensagem só com um anexo que já não existe).
        text = "\n".join(part for part in parts if part) or _NO_TEXT
        messages.append(LLMMessage(role=row.role, blocks=[LLMBlock(kind="text", text=text)]))
    return messages


def _user_blocks(text: str, context: ContextBundle, loaded: LoadedAttachments) -> list[LLMBlock]:
    """Contexto e PDF em blocos `<material>`, depois as fotos e, por último, a pergunta."""
    parts = [context.text] if context.text else []
    if loaded.pdf_text:
        note = f"\n{TRUNCATION_NOTE}" if loaded.pdf_truncated else ""
        parts.append(wrap_material("PDF anexado", loaded.pdf_text + note))
    blocks = [LLMBlock(kind="text", text="\n\n".join(parts))] if parts else []
    # `neutralize`: a pergunta não consegue forjar um bloco do app (como "solução oficial").
    question = neutralize(text).strip() or _NO_TEXT
    return [*blocks, *loaded.images, LLMBlock(kind="text", text=question)]


def _sources(context: ContextBundle, loaded: LoadedAttachments) -> list[str]:
    """Rótulos legíveis para o app mostrar ("usei: matéria, 2 materiais"), sem ids."""
    sources = source_labels(context)
    if loaded.images:
        sources.append("foto" if len(loaded.images) == 1 else f"{len(loaded.images)} fotos")
    if loaded.pdf_text:
        sources.append("PDF")
    return sources


# --- envio ---------------------------------------------------------------------------------


async def _call(
    session: AsyncSession,
    provider: LLMProvider,
    request: LLMRequest,
    reservation: quota.Reservation,
) -> tuple[str, LLMResult]:
    """Chama o provedor; em qualquer falha acerta a cota, faz commit e só então levanta."""
    async with provider_errors_to_http():
        try:
            result = await provider.complete(request)
            text = _INVALID.sub("", result.text)
            refused = result.stop_reason == "refusal"
            if refused or not text.strip():
                error = ProviderRefused if refused else ProviderError
                raise error(
                    usage=ProviderUsage(result.input_tokens, result.output_tokens, result.model)
                )
        except Exception as exc:
            # Sem uso informado (timeout, conexão, defeito nosso) é uma devolução inteira.
            await quota.settle_failed(session, reservation, usage=getattr(exc, "usage", None))
            await session.commit()  # senão o rollback da sessão desfaz a devolução
            raise
    return text, result


async def _lock_free_files(
    session: AsyncSession, user_id: UUID, file_ids: Sequence[UUID]
) -> list[File]:
    """Trava e devolve os anexos ainda livres, na ordem recebida. O que foi apagado ou usado em
    outro lugar durante a chamada fica de fora: a resposta já foi paga e não se perde."""
    if not file_ids:
        return []
    locked = {
        file.id: file
        for file in await session.scalars(
            select(File)
            .where(File.id.in_(file_ids), File.owner_id == user_id)
            .order_by(File.id)
            .with_for_update()
        )
    }
    used = set(await session.scalars(select(File.id).where(File.id.in_(locked), in_use())))
    return [locked[id_] for id_ in file_ids if id_ in locked and id_ not in used]


async def _save_exchange(
    session: AsyncSession,
    user_id: UUID,
    conversation_id: UUID,
    body: MessageIn,
    file_ids: Sequence[UUID],
    answer: str,
    model: str,
    usage_id: UUID,
) -> tuple[MessageOut, MessageOut] | None:
    """Grava pergunta, anexos e resposta, sem commit. `None` se a conversa foi apagada."""
    conversation = await _get_conversation(session, user_id, conversation_id, lock=True)
    if conversation is None:
        await _forget_usage_ref(session, user_id, conversation_id)
        return None
    files = await _lock_free_files(session, user_id, file_ids)

    # Datas sempre crescentes na conversa: a ordem de leitura não depende do relógio.
    now = clock.utcnow()
    last = await session.scalar(
        select(func.max(AiMessage.created_at)).where(AiMessage.conversation_id == conversation.id)
    )
    tick = timedelta(microseconds=1)
    asked_at = now if last is None else max(now, last + tick)
    common = {"conversation_id": conversation.id, "user_id": user_id, "mode": body.mode}
    question = AiMessage(
        **common,
        role="user",
        content=body.text,
        hint_level=body.hint_level,
        client_id=body.client_id,
        created_at=asked_at,
    )
    reply = AiMessage(
        **common,
        role="assistant",
        content=answer,
        hint_level=body.hint_level,
        usage_id=usage_id,
        model=model[:60],
        created_at=asked_at + tick,
    )
    session.add_all([question, reply])
    await session.flush()
    session.add_all(
        AiMessageFile(message_id=question.id, position=position, file_id=file.id)
        for position, file in enumerate(files)
    )
    if conversation.message_count == 0:
        title = " ".join(body.text.split())[:TITLE_CHARS].strip()
        conversation.title = title or _ATTACHMENT_TITLE
    conversation.message_count += 2
    conversation.updated_at = reply.created_at
    await session.flush()
    return _message_out(question, files), _message_out(reply, [])


async def _stored_exchange(
    session: AsyncSession, user_id: UUID, conversation_id: UUID, client_id: UUID | None
) -> SentMessageOut | None:
    """A troca já gravada com este `client_id` nesta conversa do usuário, se houver."""
    if client_id is None:
        return None
    question = await session.scalar(
        select(AiMessage).where(
            AiMessage.conversation_id == conversation_id,
            AiMessage.user_id == user_id,
            AiMessage.client_id == client_id,
        )
    )
    if question is None:
        return None
    # `_save_exchange` grava as duas com a conversa travada: a resposta é a mensagem seguinte.
    reply, usage = (
        await session.execute(
            select(AiMessage, AiUsage)
            .outerjoin(AiUsage, AiUsage.id == AiMessage.usage_id)
            .where(
                AiMessage.conversation_id == conversation_id,
                AiMessage.created_at > question.created_at,
            )
            .order_by(AiMessage.created_at)
            .limit(1)
        )
    ).one()
    files = await session.scalars(
        select(File)
        .join(AiMessageFile, AiMessageFile.file_id == File.id)
        .where(AiMessageFile.message_id == question.id)
        .order_by(AiMessageFile.position)
    )
    return SentMessageOut(
        user_message=_message_out(question, list(files)),
        assistant_message=_message_out(reply, []),
        sources_used=[],
        usage=ChatUsageOut(
            model=reply.model or "",
            input_tokens=usage.input_tokens if usage else 0,
            output_tokens=usage.output_tokens if usage else 0,
        ),
        truncated=False,
        pdf_truncated=False,
    )


async def _open_conversation(
    session: AsyncSession, user_id: UUID, conversation_id: UUID
) -> AiConversation:
    """A conversa, se ainda cabe uma pergunta com a resposta (404 e 409)."""
    conversation = await _get_conversation(session, user_id, conversation_id)
    if conversation is None:
        raise _not_found()
    if conversation.message_count + 2 > MAX_MESSAGES:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Esta conversa chegou ao limite de {MAX_MESSAGES} mensagens. Comece uma nova.",
        )
    return conversation


async def _read_sources(
    session: AsyncSession, storage: Storage, user: User, body: MessageIn
) -> tuple[LoadedAttachments, dict[UUID, str | None]]:
    """Anexos lidos e o texto dos PDFs de material, por arquivo.

    Valida no banco, encerra a transação e só então lê: a conexão fica no pool enquanto um PDF
    espera a vez ou é extraído. A sessão volta vazia, então o chamador relê tudo o que usar.
    """
    files = await check_attachments(session, user, body.file_ids, lock=False)
    material_files: list[File] = []

    async def collect(file: File) -> None:
        material_files.append(file)

    # O próprio contexto valida os materiais (404, 422) e diz de quais PDFs precisa do texto.
    await build_context(
        session,
        user,
        subject_id=None,
        topic_id=None,
        question_id=None,
        material_ids=body.material_ids,
        reveal_official_solution=False,
        use_history=False,
        preferences=None,
        pdf_text=collect,
    )
    await session.commit()
    session.expunge_all()  # senão `session.get` devolveria as linhas antigas, sem consultar

    loaded = await read_attachments(storage, files)
    try:
        texts = {f.id: await material_pdf_text(session, storage, f) for f in material_files}
    except AttachmentError as exc:  # só `busy`: responder sem o material enganaria o aluno
        raise attachment_http(exc) from None
    return loaded, texts


async def send_message(
    session: AsyncSession,
    storage: Storage,
    provider: LLMProvider,
    user: User,
    conversation_id: UUID,
    body: MessageIn,
) -> SentMessageOut:
    """Envia, ou devolve a troca que este `client_id` já gravou."""
    user_id = user.id
    stored = await _stored_exchange(session, user_id, conversation_id, body.client_id)
    if stored is not None:
        return stored
    try:
        return await _send_new(session, storage, provider, user, conversation_id, body)
    except HTTPException as exc:
        if exc.status_code != status.HTTP_409_CONFLICT:
            raise
        # A primeira pode ter terminado depois da busca acima, e aí a conversa cheia, o anexo em uso
        # ou a chave já acertada são efeito dela.
        stored = await _stored_exchange(session, user_id, conversation_id, body.client_id)
        if stored is None:
            raise
        return stored


async def _send_new(
    session: AsyncSession,
    storage: Storage,
    provider: LLMProvider,
    user: User,
    conversation_id: UUID,
    body: MessageIn,
) -> SentMessageOut:
    conversation = await _open_conversation(session, user.id, conversation_id)
    user_id = user.id
    if body.file_ids or body.material_ids:
        loaded, pdf_texts = await _read_sources(session, storage, user, body)
        # A leitura pode ter levado segundos: nada do que foi lido antes decide o que vem agora.
        user = await session.get(User, user_id)
        if user is None:
            raise _not_found()
        await consent.require_consent(user, session)
        conversation = await _open_conversation(session, user_id, conversation_id)
        await check_attachments(session, user, body.file_ids, lock=False)
    else:
        loaded, pdf_texts = LoadedAttachments([], None, False, []), {}

    async def pdf_text(file: File) -> str | None:
        return pdf_texts.get(file.id)

    reveal = body.mode in _REVEAL_MODES and await _is_catalog_question(
        session, conversation.question_id
    )
    prefs = await preferences.get(session, user)
    context = await build_context(
        session,
        user,
        subject_id=conversation.subject_id,
        topic_id=None,
        question_id=conversation.question_id,
        material_ids=body.material_ids,
        reveal_official_solution=reveal,
        use_history=consent.effective_use_history(user, await consent.get_row(session, user.id)),
        preferences=prefs,
        pdf_text=pdf_text,
    )
    request = LLMRequest(
        task=TASK,
        tier=tier_for(TASK),
        system=tutor_system(body.mode, body.hint_level, prefs),
        messages=[
            *await _history(session, conversation.id),
            LLMMessage(role="user", blocks=_user_blocks(body.text, context, loaded)),
        ],
        max_tokens=MAX_TOKENS_HINT if body.mode == "hint" else MAX_TOKENS,
    )
    chars = len(request.system) + sum(
        len(block.text or "") for message in request.messages for block in message.blocks
    )
    file_ids = [file.id for file in loaded.files]
    reservation = await quota.reserve(
        session,
        user,
        "chat",
        tier=request.tier,
        est_tokens=quota.estimate_tokens(chars, request),
        ref_type=USAGE_REF,
        ref_id=conversation.id,
        client_id=body.client_id,
    )

    answer, result = await _call(session, provider, request, reservation)

    try:
        if body.client_id is not None:
            # A reserva venceu durante a chamada e uma repetição gravou primeiro: vale a dela.
            await _get_conversation(session, user_id, conversation_id, lock=True)
            stored = await _stored_exchange(session, user_id, conversation_id, body.client_id)
            if stored is not None:
                await quota.settle_failed(
                    session,
                    reservation,
                    usage=ProviderUsage(result.input_tokens, result.output_tokens, result.model),
                )
                await session.commit()
                return stored
        saved = await _save_exchange(
            session,
            user_id,
            conversation_id,
            body,
            file_ids,
            answer,
            result.model,
            reservation.usage_id,
        )
        await quota.settle(
            session,
            reservation,
            model=result.model,
            input_tokens=result.input_tokens,
            output_tokens=result.output_tokens,
        )
        await session.commit()
    except Exception:
        # O provedor cobrou, mas o aluno ficou sem a resposta: contam só os tokens do mês.
        await session.rollback()
        await quota.settle_failed(
            session,
            reservation,
            usage=ProviderUsage(result.input_tokens, result.output_tokens, result.model),
        )
        await session.commit()
        raise
    if saved is None:
        raise _not_found()
    return SentMessageOut(
        user_message=saved[0],
        assistant_message=saved[1],
        sources_used=_sources(context, loaded),
        usage=ChatUsageOut(
            model=result.model,
            input_tokens=result.input_tokens,
            output_tokens=result.output_tokens,
        ),
        truncated=result.stop_reason == "max_tokens",
        pdf_truncated=loaded.pdf_truncated,
    )
