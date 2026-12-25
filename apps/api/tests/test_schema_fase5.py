from uuid import uuid4

import pytest
from sqlalchemy import delete, inspect, select, text
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal, engine
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Invitation,
    Message,
    MessageAttachment,
    MessageMention,
    MessageReaction,
)
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.moderation.models import Report
from estudos.modules.social.models import Post
from estudos.modules.users.models import User


async def _user_id(email: str):
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def _commit(*rows):
    async with SessionLocal() as s:
        s.add_all(rows)
        await s.commit()


async def _commit_fails(*rows):
    async with SessionLocal() as s:
        s.add_all(rows)
        with pytest.raises(IntegrityError):
            await s.commit()


def _columns(table: str):
    async def run():
        async with engine.connect() as conn:
            return await conn.run_sync(
                lambda c: {col["name"] for col in inspect(c).get_columns(table)}
            )

    return run()


async def _community(user_id, **extra) -> Community:
    values = {
        "name": "ENEM 2027",
        "category": "enem",
        "visibility": "public",
        "join_policy": "open",
        "search_text": "enem 2027",
        "created_by": user_id,
        **extra,
    }
    community = Community(**values)
    await _commit(community)
    return community


async def _channel(community_id, user_id, name="Geral", **extra) -> Channel:
    values = {
        "community_id": community_id,
        "name": name,
        "name_key": name.lower(),
        "visibility": "public",
        "created_by": user_id,
        **extra,
    }
    channel = Channel(**values)
    await _commit(channel)
    return channel


async def _message(channel_id, author_id, **extra) -> Message:
    message = Message(channel_id=channel_id, author_id=author_id, body="oi", **extra)
    await _commit(message)
    return message


def _file(owner_id, key: str) -> File:
    return File(owner_id=owner_id, storage_key=key, mime="image/png", size_bytes=1, sha256="0" * 64)


async def _count(model) -> int:
    async with SessionLocal() as s:
        return len((await s.scalars(select(model))).all())


async def test_tables_and_columns_exist():
    expected = {
        "communities": {
            "id",
            "name",
            "description",
            "category",
            "visibility",
            "join_policy",
            "image_file_id",
            "created_by",
            "search_text",
            "deleted_at",
            "created_at",
        },
        "community_members": {"community_id", "user_id", "role", "status", "created_at"},
        "invitations": {
            "id",
            "community_id",
            "inviter_id",
            "invitee_id",
            "status",
            "created_at",
            "responded_at",
        },
        "channels": {
            "id",
            "community_id",
            "name",
            "name_key",
            "topic",
            "visibility",
            "created_by",
            "deleted_at",
            "created_at",
        },
        "channel_members": {"channel_id", "user_id", "created_at"},
        "messages": {
            "id",
            "channel_id",
            "author_id",
            "body",
            "reply_to_id",
            "question_id",
            "hidden_at",
            "deleted_at",
            "deleted_by",
            "created_at",
        },
        "message_attachments": {"message_id", "file_id", "position"},
        "message_reactions": {"message_id", "user_id", "code"},
        "message_mentions": {"message_id", "user_id"},
        "posts": {"community_id"},
        "materials": {"source_message_id"},
    }
    for table, cols in expected.items():
        assert cols <= await _columns(table), table


@pytest.mark.parametrize(
    "extra",
    [
        {"visibility": "secret"},
        {"join_policy": "closed"},
        {"category": "culinaria"},
        # Privada so entra por convite; publica nunca e `invite`.
        {"visibility": "private", "join_policy": "open"},
        {"visibility": "private", "join_policy": "approval"},
        {"visibility": "public", "join_policy": "invite"},
    ],
)
async def test_community_invalid_values_rejected(ana, extra):
    uid = await _user_id("ana@example.com")
    values = {
        "name": "x",
        "category": "enem",
        "visibility": "public",
        "join_policy": "open",
        "created_by": uid,
        **extra,
    }
    await _commit_fails(Community(**values))


async def test_community_valid_combinations_accepted(ana):
    uid = await _user_id("ana@example.com")
    await _community(uid, join_policy="approval")
    await _community(uid, visibility="private", join_policy="invite")
    for category in (
        "enem",
        "vestibular",
        "concurso",
        "faculdade",
        "escola",
        "idiomas",
        "tecnologia",
        "outro",
    ):
        await _community(uid, category=category)


@pytest.mark.parametrize("extra", [{"role": "owner"}, {"status": "left"}])
async def test_member_invalid_values_rejected(ana, extra):
    uid = await _user_id("ana@example.com")
    community = await _community(uid)
    values = {"role": "member", "status": "active", **extra}
    await _commit_fails(CommunityMember(community_id=community.id, user_id=uid, **values))


async def test_member_valid_values_and_duplicate(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a)
    await _commit(
        CommunityMember(community_id=community.id, user_id=a, role="admin", status="active"),
        CommunityMember(community_id=community.id, user_id=b, role="moderator", status="pending"),
    )
    await _commit_fails(
        CommunityMember(community_id=community.id, user_id=b, role="member", status="banned")
    )


async def test_invitation_invalid_status_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a, visibility="private", join_policy="invite")
    await _commit_fails(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="maybe")
    )


async def test_invitation_to_self_rejected(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a, visibility="private", join_policy="invite")
    await _commit_fails(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=a, status="pending")
    )


async def test_two_pending_invitations_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a, visibility="private", join_policy="invite")
    await _commit(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="pending")
    )
    await _commit_fails(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="pending")
    )


async def test_pending_after_decline_allowed(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a, visibility="private", join_policy="invite")
    await _commit(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="declined"),
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="revoked"),
    )
    await _commit(
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="pending")
    )
    # Outra comunidade nao colide com o convite pendente.
    other = await _community(a, visibility="private", join_policy="invite")
    await _commit(Invitation(community_id=other.id, inviter_id=a, invitee_id=b, status="pending"))


async def test_channel_invalid_visibility_rejected(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    await _commit_fails(
        Channel(
            community_id=community.id,
            name="Geral",
            name_key="geral",
            visibility="hidden",
            created_by=a,
        )
    )


async def test_channel_name_unique_among_live(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    await _channel(community.id, a, "Geral")
    await _commit_fails(
        Channel(
            community_id=community.id,
            name="GERAL",
            name_key="geral",
            visibility="public",
            created_by=a,
        )
    )
    # Outra comunidade pode ter o mesmo nome.
    other = await _community(a)
    await _channel(other.id, a, "Geral")


async def test_deleted_channel_name_reusable(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    old = await _channel(community.id, a, "Geral")
    async with SessionLocal() as s:
        await s.execute(text("UPDATE channels SET deleted_at = now() WHERE id = :i"), {"i": old.id})
        await s.commit()
    await _channel(community.id, a, "Geral")


async def test_channel_members_primary_key(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a, "Privado", visibility="private")
    await _commit(ChannelMember(channel_id=channel.id, user_id=a))
    await _commit_fails(ChannelMember(channel_id=channel.id, user_id=a))


async def test_message_defaults_and_optional_body(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = Message(channel_id=channel.id, author_id=a)
    await _commit(message)
    async with SessionLocal() as s:
        row = await s.get(Message, message.id)
        assert row.created_at is not None
        assert (row.body, row.reply_to_id, row.hidden_at, row.deleted_at) == (None,) * 4


async def test_deleting_reply_target_nulls_reply_to(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    first = await _message(channel.id, a)
    second = await _message(channel.id, a, reply_to_id=first.id)
    async with SessionLocal() as s:
        await s.execute(delete(Message).where(Message.id == first.id))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.get(Message, second.id)).reply_to_id is None


async def test_deleting_question_nulls_message_question(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a, question_id=catalog["question_ids"][0])
    async with SessionLocal() as s:
        await s.execute(text("DELETE FROM questions"))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.get(Message, message.id)).question_id is None


async def test_attachment_file_is_unique(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    files = [_file(a, f"k{i}") for i in range(2)]
    await _commit(*files)
    m1, m2 = await _message(channel.id, a), await _message(channel.id, a)
    await _commit(MessageAttachment(message_id=m1.id, file_id=files[0].id, position=0))
    # O mesmo arquivo nao entra em duas mensagens.
    await _commit_fails(MessageAttachment(message_id=m2.id, file_id=files[0].id, position=0))
    # A posicao e unica dentro da mensagem.
    await _commit_fails(MessageAttachment(message_id=m1.id, file_id=files[1].id, position=0))
    await _commit(MessageAttachment(message_id=m1.id, file_id=files[1].id, position=1))


async def test_deleting_file_in_use_by_message_is_blocked(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    file = _file(a, "em-uso")
    await _commit(file)
    message = await _message(channel.id, a)
    await _commit(MessageAttachment(message_id=message.id, file_id=file.id, position=0))
    async with SessionLocal() as s:
        with pytest.raises(IntegrityError):
            await s.execute(delete(File).where(File.id == file.id))
            await s.commit()
    assert await _count(File) == 1
    assert await _count(MessageAttachment) == 1


async def test_deleting_user_with_message_attachments_works(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    file = _file(a, "anexo-da-ana")
    await _commit(file)
    message = await _message(channel.id, a)
    await _commit(
        MessageAttachment(message_id=message.id, file_id=file.id, position=0),
        MessageReaction(message_id=message.id, user_id=a, code="like"),
        MessageMention(message_id=message.id, user_id=b),
    )
    async with SessionLocal() as s:
        await s.execute(delete(User).where(User.id == a))
        await s.commit()
    for model in (Message, MessageAttachment, MessageReaction, MessageMention, File):
        assert await _count(model) == 0, model.__name__
    # O canal e a comunidade sobrevivem (so `created_by` vira nulo).
    assert await _count(Channel) == 1
    async with SessionLocal() as s:
        assert (await s.get(Community, community.id)).created_by is None
        assert (await s.get(Channel, channel.id)).created_by is None


async def test_deleting_community_cascades_members_and_channels(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    private = await _channel(community.id, a, "Privado", visibility="private")
    message = await _message(channel.id, a)
    file = _file(a, "anexo")
    await _commit(file)
    post = Post(author_id=a, kind="text", body="oi", visibility="public", community_id=community.id)
    await _commit(
        CommunityMember(community_id=community.id, user_id=a, role="admin", status="active"),
        CommunityMember(community_id=community.id, user_id=b, role="member", status="active"),
        Invitation(community_id=community.id, inviter_id=a, invitee_id=b, status="pending"),
        ChannelMember(channel_id=private.id, user_id=b),
        MessageAttachment(message_id=message.id, file_id=file.id, position=0),
        MessageReaction(message_id=message.id, user_id=b, code="heart"),
        post,
    )
    async with SessionLocal() as s:
        await s.execute(delete(Community).where(Community.id == community.id))
        await s.commit()
    for model in (
        CommunityMember,
        Invitation,
        Channel,
        ChannelMember,
        Message,
        MessageAttachment,
        MessageReaction,
    ):
        assert await _count(model) == 0, model.__name__
    # O post sobrevive, desligado da comunidade; o arquivo (so o anexo some) tambem.
    async with SessionLocal() as s:
        assert (await s.get(Post, post.id)).community_id is None
    assert await _count(File) == 1


async def test_post_community_nulled_when_community_deleted(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    post = Post(author_id=a, kind="text", body="oi", visibility="public", community_id=community.id)
    await _commit(post)
    async with SessionLocal() as s:
        await s.execute(delete(Community).where(Community.id == community.id))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.get(Post, post.id)).community_id is None


async def test_deleting_image_file_nulls_community_image(ana):
    a = await _user_id("ana@example.com")
    file = _file(a, "capa")
    await _commit(file)
    community = await _community(a, image_file_id=file.id)
    async with SessionLocal() as s:
        await s.execute(delete(File).where(File.id == file.id))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.get(Community, community.id)).image_file_id is None


def _material(user_id, subject_id, **extra) -> Material:
    return Material(user_id=user_id, subject_id=subject_id, kind="note", title="t", **extra)


async def test_materials_origin_message_accepted(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    await _commit(
        _material(
            a,
            catalog["subject_id"],
            origin="message",
            source_message_id=message.id,
            source_position=0,
        )
    )


async def test_materials_cannot_have_two_sources(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    post = Post(author_id=a, kind="text", body="oi", visibility="public")
    await _commit(post)
    await _commit_fails(
        _material(
            a,
            catalog["subject_id"],
            origin="message",
            source_message_id=message.id,
            source_post_id=post.id,
            source_position=0,
        )
    )


async def test_materials_message_source_needs_position(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    await _commit_fails(
        _material(a, catalog["subject_id"], origin="message", source_message_id=message.id)
    )


async def test_material_from_same_message_and_subject_rejected(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)

    def make(position):
        return _material(
            a,
            catalog["subject_id"],
            origin="message",
            source_message_id=message.id,
            source_position=position,
        )

    await _commit(make(0))
    await _commit_fails(make(0))
    await _commit(make(1))


async def test_deleting_message_nulls_material_source(ana, catalog):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    material = _material(
        a,
        catalog["subject_id"],
        origin="message",
        source_message_id=message.id,
        source_position=0,
    )
    await _commit(material)
    async with SessionLocal() as s:
        await s.execute(delete(Message).where(Message.id == message.id))
        await s.commit()
    async with SessionLocal() as s:
        row = await s.get(Material, material.id)
        assert row is not None
        assert row.source_message_id is None
        assert row.origin == "message"


async def test_materials_invalid_origin_still_rejected(ana, catalog):
    a = await _user_id("ana@example.com")
    await _commit_fails(_material(a, catalog["subject_id"], origin="web"))


async def test_reaction_invalid_code_rejected(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    await _commit_fails(MessageReaction(message_id=message.id, user_id=a, code="boom"))


async def test_reaction_valid_codes_and_duplicate_rejected(ana):
    a = await _user_id("ana@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    await _commit(
        *[
            MessageReaction(message_id=message.id, user_id=a, code=code)
            for code in ("like", "heart", "laugh", "party", "think", "check")
        ]
    )
    await _commit_fails(MessageReaction(message_id=message.id, user_id=a, code="like"))


async def test_mention_duplicate_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    community = await _community(a)
    channel = await _channel(community.id, a)
    message = await _message(channel.id, a)
    await _commit(MessageMention(message_id=message.id, user_id=b))
    await _commit_fails(MessageMention(message_id=message.id, user_id=b))


@pytest.mark.parametrize("target_type", ["post", "comment", "user", "message"])
async def test_report_target_types_accepted(ana, target_type):
    a = await _user_id("ana@example.com")
    await _commit(Report(reporter_id=a, target_type=target_type, target_id=uuid4(), reason="spam"))


async def test_report_invalid_target_type_rejected(ana):
    a = await _user_id("ana@example.com")
    await _commit_fails(
        Report(reporter_id=a, target_type="channel", target_id=uuid4(), reason="spam")
    )


async def test_indexes_declared_on_models():
    async with engine.connect() as conn:
        rows = await conn.execute(text("SELECT indexname, indexdef FROM pg_indexes"))
        defs = {name: definition for name, definition in rows}
    assert "gin_trgm_ops" in defs["ix_communities_search_trgm"]
    assert "USING gin" in defs["ix_communities_search_trgm"]
    assert "(image_file_id)" in defs["ix_communities_image_file"]
    assert "(author_id)" in defs["ix_messages_author"]
    assert "(visibility, deleted_at)" in defs["ix_communities_visibility_deleted"]
    assert "(user_id, status)" in defs["ix_cm_user_status"]
    assert "(community_id, status, role)" in defs["ix_cm_community_status_role"]
    assert "(invitee_id, status)" in defs["ix_invitations_invitee_status"]
    pending = defs["uq_invitations_one_pending"]
    assert "UNIQUE" in pending
    assert "(community_id, invitee_id)" in pending
    assert "status" in pending.split("WHERE")[1] and "'pending'" in pending
    live = defs["uq_channels_name"]
    assert "UNIQUE" in live
    assert "(community_id, name_key)" in live
    assert "deleted_at IS NULL" in live
    assert "created_at DESC" in defs["ix_messages_channel_created"]
    assert "id DESC" in defs["ix_messages_channel_created"]
    assert "created_at DESC" in defs["ix_posts_community_created"]
    per_subject = defs["uq_materials_message_per_subject"]
    assert "UNIQUE" in per_subject
    assert "(user_id, source_message_id, subject_id, source_position)" in per_subject
    assert "source_message_id IS NOT NULL" in per_subject
