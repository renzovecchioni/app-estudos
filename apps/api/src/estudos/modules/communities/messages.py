"""Mensagens dos canais: enviar, listar e apagar (Fase 5).

Toda leitura passa por `visibility.readable_messages` (listas, alvo de resposta, arquivos) ou
`get_readable_message` (uma por id); a excecao, que nada devolve, e apagar
(`_get_deletable_message`). Todo `MessageOut` sai de `_build_message_outs`, com um numero fixo de
consultas para qualquer quantidade de mensagens.
"""

import re
from collections import defaultdict
from collections.abc import Collection, Sequence
from datetime import timedelta
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import and_, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.storage import Storage
from estudos.modules.communities import events, policy
from estudos.modules.communities.channels import member_readers
from estudos.modules.communities.members import MODERATION_ONLY, person_fields
from estudos.modules.communities.models import (
    Channel,
    Community,
    CommunityMember,
    Message,
    MessageAttachment,
    MessageMention,
    MessageReaction,
)
from estudos.modules.communities.schemas import (
    MentionOut,
    MessageAttachmentOut,
    MessageIn,
    MessageOut,
    MessagePage,
    MessageQuestion,
    ReactionsOut,
    ReplyOut,
    ReplyUnavailable,
)
from estudos.modules.communities.service import lock_people
from estudos.modules.communities.visibility import (
    MESSAGE_NOT_FOUND,
    active_role,
    can_write_here,
    get_readable_channel,
    get_readable_message,
    readable_channels,
    readable_messages,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import FILE_IN_USE, FILE_NOT_FOUND, in_use
from estudos.modules.profiles.service import blocked_ids, require_participation
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor
from estudos.modules.users.schemas import USERNAME_RE

PAGE_SIZE = 30
MAX_MENTIONS = 10
EXCERPT_MAX = 120
# `@` no comeco de uma palavra (o de um e-mail nao conta), ate o fim dela.
_MENTION_TOKEN = re.compile(r"(?<![\w@])@(\w+)")


# --- montagem -----------------------------------------------------------------------------


async def _load_attachments(
    session: AsyncSession, ids: Collection[UUID]
) -> dict[UUID, list[MessageAttachmentOut]]:
    found = await session.execute(
        select(MessageAttachment, File.mime)
        .join(File, File.id == MessageAttachment.file_id)
        .where(MessageAttachment.message_id.in_(ids))
        .order_by(MessageAttachment.message_id, MessageAttachment.position)
    )
    out = defaultdict(list)
    for a, mime in found:
        out[a.message_id].append(
            MessageAttachmentOut(file_id=a.file_id, mime=mime, position=a.position)
        )
    return out


async def _load_reactions(
    session: AsyncSession, viewer: User, ids: Collection[UUID]
) -> dict[UUID, dict[str, tuple[int, bool]]]:
    """Por mensagem, codigo -> (quantas pessoas, se `viewer` e uma delas)."""
    found = await session.execute(
        select(
            MessageReaction.message_id,
            MessageReaction.code,
            func.count(),
            func.bool_or(MessageReaction.user_id == viewer.id),
        )
        .where(MessageReaction.message_id.in_(ids))
        .group_by(MessageReaction.message_id, MessageReaction.code)
    )
    out = defaultdict(dict)
    for message_id, code, count, mine in found:
        out[message_id][code] = (count, mine)
    return out


def reaction_summary(reacted: dict[str, tuple[int, bool]]) -> ReactionsOut:
    """Os codigos na ordem de `policy.REACTION_CODES`, sempre a mesma."""
    codes = [c for c in policy.REACTION_CODES if c in reacted]
    return ReactionsOut(
        reactions={c: reacted[c][0] for c in codes},
        my_reactions=[c for c in codes if reacted[c][1]],
    )


async def reactions_of(session: AsyncSession, viewer: User, message_id: UUID) -> ReactionsOut:
    """O resumo de uma mensagem que quem chama ja conferiu que `viewer` le."""
    return reaction_summary((await _load_reactions(session, viewer, [message_id]))[message_id])


async def _load_mentions(
    session: AsyncSession,
    viewer: User,
    channel: Channel,
    community: Community,
    ids: Collection[UUID],
) -> dict[UUID, list[MentionOut]]:
    """So quem AINDA le o canal como membro e nao tem bloqueio com `viewer`: quem saiu ou se
    escondeu dele nao tem o id nem o `username` atual revelados."""
    found = await session.execute(
        select(MessageMention.message_id, User.id, User.username)
        .join(User, User.id == MessageMention.user_id)
        .where(
            MessageMention.message_id.in_(ids),
            User.username.is_not(None),
            User.id.in_(member_readers(channel, community)),
            User.id.not_in(await blocked_ids(session, viewer.id)),
        )
        .order_by(User.username)
    )
    out = defaultdict(list)
    for message_id, user_id, username in found:
        out[message_id].append(MentionOut(user_id=user_id, username=username))
    return out


async def _load_replies(
    session: AsyncSession, viewer: User, ids: Collection[UUID]
) -> dict[UUID, ReplyOut]:
    """Os alvos de resposta que `viewer` le; os demais ficam de fora."""
    if not ids:
        return {}
    found = await session.execute(
        select(Message.id, User.username, func.left(Message.body, EXCERPT_MAX))
        .join(User, User.id == Message.author_id)
        .where(Message.id.in_(ids), readable_messages(viewer))
    )
    return {
        id_: ReplyOut(id=id_, author_username=username, excerpt=excerpt)
        for id_, username, excerpt in found
    }


async def _load_questions(
    session: AsyncSession, ids: Collection[UUID]
) -> dict[UUID, MessageQuestion]:
    """So do catalogo e so o que pode ser mostrado: o gabarito nem sai do banco."""
    if not ids:
        return {}
    found = await session.execute(
        select(Question.id, Question.statement, Subject.name)
        .join(Topic, Topic.id == Question.topic_id)
        .join(Subject, Subject.id == Topic.subject_id)
        .where(Question.id.in_(ids), Subject.owner_id.is_(None))
    )
    return {
        id_: MessageQuestion(id=id_, statement=statement, subject_name=name)
        for id_, statement, name in found
    }


async def _build_message_outs(
    session: AsyncSession,
    viewer: User,
    channel: Channel,
    community: Community,
    rows: Sequence[tuple[Message, User]],
) -> list[MessageOut]:
    """`MessageOut` de cada (mensagem, autor), na ordem recebida, tudo em lote.

    Quem chama ja filtrou por `readable_messages` e so traz mensagens de `channel`.
    """
    if not rows:
        return []
    ids = [m.id for m, _ in rows]
    attachments = await _load_attachments(session, ids)
    reactions = await _load_reactions(session, viewer, ids)
    mentions = await _load_mentions(session, viewer, channel, community, ids)
    replies = await _load_replies(session, viewer, {m.reply_to_id for m, _ in rows} - {None})
    questions = await _load_questions(session, {m.question_id for m, _ in rows} - {None})
    out = []
    for m, author in rows:
        summary = reaction_summary(reactions.get(m.id, {}))
        mentioned = mentions.get(m.id, [])
        reply = None
        if m.reply_to_id is not None:
            reply = replies.get(m.reply_to_id) or ReplyUnavailable()
        out.append(
            MessageOut(
                id=m.id,
                channel_id=m.channel_id,
                author=person_fields(viewer, author),
                body=m.body,
                created_at=m.created_at,
                attachments=attachments.get(m.id, []),
                reply_to=reply,
                question=questions.get(m.question_id),
                mentions=mentioned,
                mentions_me=any(x.user_id == viewer.id for x in mentioned),
                reactions=summary.reactions,
                my_reactions=summary.my_reactions,
                status="ok" if m.hidden_at is None else "em_analise",
            )
        )
    return out


async def list_messages(
    session: AsyncSession, viewer: User, channel_id: UUID, cursor: str | None
) -> MessagePage:
    """As que `viewer` le, mais novas primeiro, 30 por pagina. As demais sao omitidas no SQL:
    nao deixam marcador nem ocupam vaga."""
    channel, community, _ = await get_readable_channel(session, viewer, channel_id)
    query = (
        select(Message, User)
        .join(User, User.id == Message.author_id)
        .where(Message.channel_id == channel.id, readable_messages(viewer))
    )
    if cursor is not None:
        query = query.where(tuple_(Message.created_at, Message.id) < tuple_(*decode_cursor(cursor)))
    query = query.order_by(Message.created_at.desc(), Message.id.desc()).limit(PAGE_SIZE + 1)
    rows = (await session.execute(query)).all()
    page = rows[:PAGE_SIZE]
    return MessagePage(
        items=await _build_message_outs(session, viewer, channel, community, page),
        next_cursor=(
            encode_cursor(page[-1].Message.created_at, page[-1].Message.id)
            if len(rows) > PAGE_SIZE
            else None
        ),
    )


# --- enviar -------------------------------------------------------------------------------


async def _get_writable_channel(
    session: AsyncSession, user: User, channel_id: UUID
) -> tuple[Channel, Community]:
    """404 se `user` nao le o canal; 403 se le mas nao escreve."""
    channel, community, membership = await get_readable_channel(session, user, channel_id)
    if not can_write_here(user, community, membership):
        if active_role(membership) is not None:
            require_participation(user, "enviar mensagens")
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Entre na comunidade para enviar mensagens neste canal"
        )
    return channel, community


async def _check_daily_limit(session: AsyncSession, user: User) -> None:
    """429 no teto de 24 horas, somando todos os canais e as apagadas (apagar nao abre vaga).

    Sem trava: envios simultaneos podem passar um pouco do teto, no maximo o que o limite por IP
    deixar.
    """
    recent = await session.scalar(
        select(func.count())
        .select_from(Message)
        .where(Message.author_id == user.id, Message.created_at >= func.now() - timedelta(hours=24))
    )
    if recent >= policy.MAX_MESSAGES_PER_DAY:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"Limite de {policy.MAX_MESSAGES_PER_DAY} mensagens em 24 horas. Tente mais tarde.",
        )


async def _claim_attachments(session: AsyncSession, user: User, ids: list[UUID]) -> None:
    """Confere e trava (ate o commit) os anexos: do proprio usuario, permitidos e sem uso.

    A trava vem ANTES de `in_use`, em ordem de id: outro envio com o mesmo arquivo, ou a exclusao
    dele, espera e ve o resultado deste.
    """
    if not ids:
        return
    files = (
        await session.scalars(
            select(File)
            .where(File.id.in_(ids), File.owner_id == user.id)
            .order_by(File.id)
            .with_for_update()
        )
    ).all()
    if len(files) != len(ids):  # inexistente ou de outra pessoa: nao revela qual
        raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND)
    has_image = any(f.mime.startswith("image/") for f in files)
    if has_image and not policy.can_send_image(
        restricted_minor=is_restricted_minor(user.birth_date)
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Imagens so para maiores de 18 anos com data de nascimento informada",
        )
    if await session.scalar(select(File.id).where(File.id.in_(ids), in_use()).limit(1)):
        raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE)


def _mentioned_usernames(body: str | None) -> set[str]:
    tokens = (t.lower() for t in _MENTION_TOKEN.findall(body or ""))
    return {t for t in tokens if USERNAME_RE.fullmatch(t)}


async def _resolve_mentions(
    session: AsyncSession, author: User, channel: Channel, community: Community, body: str | None
) -> list[UUID]:
    """Os primeiros `MAX_MENTIONS` citados que sao membros e leem o canal. Os outros nomes sao
    ignorados sem aviso; quem tem bloqueio com o autor conta como quem nao e membro."""
    usernames = _mentioned_usernames(body)
    if not usernames:
        return []
    found = await session.scalars(
        select(User.id)
        .where(
            User.username.in_(usernames),
            User.id.in_(member_readers(channel, community)),
            User.id.not_in(await blocked_ids(session, author.id)),
        )
        .order_by(func.strpos(func.lower(body), "@" + User.username), User.id)
        .limit(MAX_MENTIONS)
    )
    return list(found)


async def lock_own_membership(session: AsyncSession, community_id: UUID, user_id: UUID) -> None:
    """Quem remove ou bane espera o fim deste envio, ou este envio espera e ve a remocao."""
    await session.execute(
        select(CommunityMember.user_id)
        .where(CommunityMember.community_id == community_id, CommunityMember.user_id == user_id)
        .with_for_update(read=True)
    )


async def send_message(
    session: AsyncSession, storage: Storage, user: User, channel_id: UUID, data: MessageIn
) -> MessageOut:
    """Grava a mensagem e avisa o canal na mesma transacao.

    Travas: arquivos, pessoas (autor e citados), vinculo do autor; a permissao e relida depois
    delas (ver a ordem no topo de `members`). `storage` ainda nao e usado: os bytes dos anexos ja
    foram gravados, sem metadados, no envio do arquivo.
    """
    channel, community = await _get_writable_channel(session, user, channel_id)
    await _check_daily_limit(session, user)
    await _claim_attachments(session, user, data.attachment_file_ids)
    mentioned = await _resolve_mentions(session, user, channel, community, data.body)
    await lock_people(session, user.id, *mentioned)
    await lock_own_membership(session, community.id, user.id)
    channel, community = await _get_writable_channel(session, user, channel_id)

    if data.reply_to_id is not None:
        target = await get_readable_message(session, user, data.reply_to_id)
        if target.channel_id != channel.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, MESSAGE_NOT_FOUND)
    if data.question_id is not None and not await _load_questions(session, {data.question_id}):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Questao nao encontrada")

    message = Message(
        channel_id=channel.id,
        author_id=user.id,
        body=data.body,
        reply_to_id=data.reply_to_id,
        question_id=data.question_id,
    )
    session.add(message)
    await session.flush()
    session.add_all(
        MessageAttachment(message_id=message.id, position=i, file_id=file_id)
        for i, file_id in enumerate(data.attachment_file_ids)
    )
    session.add_all(MessageMention(message_id=message.id, user_id=u) for u in mentioned)
    await session.flush()
    await events.message(session, channel.id)
    return (await _build_message_outs(session, user, channel, community, [(message, user)]))[0]


# --- apagar -------------------------------------------------------------------------------


async def _get_deletable_message(session: AsyncSession, actor: User, message_id: UUID) -> Message:
    """A mensagem que `actor` pode apagar. Rele tudo: repetir depois da trava da o estado atual.

    UNICA rota com id de mensagem que nao exige le-la: a moderacao so precisa ler o CANAL, senao
    bloquear os moderadores (ou uma denuncia ja ter ocultado a mensagem) protegeria o autor. Por
    isso nada da mensagem pode sair daqui para a resposta.
    404 unico se nao existe, foi apagada, o canal nao e legivel ou, para quem nao modera, a
    mensagem nao e legivel; 403 se le a mensagem de outra pessoa e nao modera.
    """
    found = (
        await session.execute(
            select(Message, CommunityMember, readable_messages(actor))
            .join(Channel, Channel.id == Message.channel_id)
            .outerjoin(
                CommunityMember,
                and_(
                    CommunityMember.community_id == Channel.community_id,
                    CommunityMember.user_id == actor.id,
                ),
            )
            .where(Message.id == message_id, Message.deleted_at.is_(None), readable_channels(actor))
            .execution_options(populate_existing=True)
        )
    ).first()
    if found is not None:
        message, membership, readable = found
        if message.author_id == actor.id or policy.can_moderate(role=active_role(membership)):
            return message
        if readable:
            raise HTTPException(status.HTTP_403_FORBIDDEN, MODERATION_ONLY)
    raise HTTPException(status.HTTP_404_NOT_FOUND, MESSAGE_NOT_FOUND)


async def delete_message(session: AsyncSession, actor: User, message_id: UUID) -> None:
    """Exclusao logica: a mensagem some para todos e nenhuma rota devolve o texto de apagada.

    O texto so e limpo quando o autor apaga a propria mensagem fora de analise. Fica no banco,
    como prova para o operador, se a moderacao apagou (`deleted_by`) ou se o autor apagou a que
    estava oculta por denuncias (`deleted_by` nulo e `hidden_at` preenchido).

    A trava da mensagem ordena autor, moderacao e denuncia que a oculta: quem espera decide pelo
    estado final, entao a prova nao se perde numa corrida.
    """
    message = await _get_deletable_message(session, actor, message_id)
    await session.refresh(message, with_for_update={"key_share": True})
    message = await _get_deletable_message(session, actor, message_id)
    if message.author_id != actor.id:
        message.deleted_by = actor.id
    elif message.hidden_at is None:
        message.body = None
    message.deleted_at = clock.utcnow()
    await session.flush()
    await events.message(session, message.channel_id)
