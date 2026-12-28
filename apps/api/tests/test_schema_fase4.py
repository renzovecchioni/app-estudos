from uuid import uuid4

import pytest
from sqlalchemy import delete, inspect, select, text
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal, engine
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.moderation.models import Report
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.social.models import (
    Comment,
    Post,
    PostAnswer,
    PostAttachment,
    PostSupport,
    SavedPost,
)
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


async def _post(author_id, **extra) -> Post:
    values = {"kind": "text", "body": "oi", "visibility": "public", **extra}
    post = Post(author_id=author_id, **values)
    await _commit(post)
    return post


def _columns(table: str) -> set[str]:
    async def run():
        async with engine.connect() as conn:
            return await conn.run_sync(
                lambda c: {col["name"] for col in inspect(c).get_columns(table)}
            )

    return run()


async def test_tables_and_columns_exist():
    expected = {
        "users": {"avatar_file_id", "interests", "search_text"},
        "follows": {"follower_id", "followee_id", "status", "created_at"},
        "blocks": {"blocker_id", "blocked_id", "created_at"},
        "posts": {
            "id",
            "author_id",
            "kind",
            "title",
            "body",
            "visibility",
            "subject_id",
            "topic_id",
            "question",
            "achievement",
            "search_text",
            "hidden_at",
            "deleted_at",
            "created_at",
        },
        "post_attachments": {"post_id", "file_id", "position"},
        "post_supports": {"user_id", "post_id"},
        "post_answers": {"user_id", "post_id", "choice_index", "created_at"},
        "saved_posts": {"user_id", "post_id", "created_at"},
        "comments": {
            "id",
            "post_id",
            "author_id",
            "parent_id",
            "body",
            "mark",
            "hidden_at",
            "deleted_at",
            "created_at",
        },
        "reports": {
            "id",
            "reporter_id",
            "target_type",
            "target_id",
            "reason",
            "details",
            "status",
            "created_at",
        },
        "materials": {"origin", "source_post_id", "source_label", "source_position"},
    }
    for table, cols in expected.items():
        assert cols <= await _columns(table), table


async def test_follow_self_rejected(ana):
    uid = await _user_id("ana@example.com")
    await _commit_fails(Follow(follower_id=uid, followee_id=uid, status="accepted"))


async def test_follow_invalid_status_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    await _commit_fails(Follow(follower_id=a, followee_id=b, status="blocked"))


async def test_follow_duplicate_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    await _commit(Follow(follower_id=a, followee_id=b, status="pending"))
    await _commit_fails(Follow(follower_id=a, followee_id=b, status="accepted"))


async def test_block_self_rejected(ana):
    uid = await _user_id("ana@example.com")
    await _commit_fails(Block(blocker_id=uid, blocked_id=uid))


async def test_block_duplicate_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    await _commit(Block(blocker_id=a, blocked_id=b))
    await _commit_fails(Block(blocker_id=a, blocked_id=b))


@pytest.mark.parametrize("field,value", [("kind", "video"), ("visibility", "private")])
async def test_post_invalid_enum_rejected(ana, field, value):
    uid = await _user_id("ana@example.com")
    values = {"kind": "text", "visibility": "public", field: value}
    await _commit_fails(Post(author_id=uid, body="oi", **values))


async def test_post_defaults(ana):
    uid = await _user_id("ana@example.com")
    post = Post(author_id=uid, kind="text", body="oi", visibility="public")
    await _commit(post)
    async with SessionLocal() as s:
        row = await s.get(Post, post.id)
        assert row.created_at is not None
        assert (row.hidden_at, row.deleted_at, row.question) == (None, None, None)


async def test_comment_invalid_mark_rejected(ana):
    uid = await _user_id("ana@example.com")
    post = await _post(uid, kind="doubt")
    await _commit_fails(Comment(post_id=post.id, author_id=uid, body="x", mark="best"))


async def test_two_accepted_comments_in_same_post_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    post = await _post(a, kind="doubt")
    await _commit(Comment(post_id=post.id, author_id=b, body="um", mark="accepted"))
    await _commit_fails(Comment(post_id=post.id, author_id=b, body="dois", mark="accepted"))


async def test_many_helpful_comments_in_same_post_allowed(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    post = await _post(a, kind="doubt")
    await _commit(
        Comment(post_id=post.id, author_id=b, body="um", mark="helpful"),
        Comment(post_id=post.id, author_id=b, body="dois", mark="helpful"),
        Comment(post_id=post.id, author_id=b, body="tres"),
    )


async def test_accepted_in_two_posts_allowed(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    p1, p2 = await _post(a, kind="doubt"), await _post(a, kind="doubt")
    await _commit(
        Comment(post_id=p1.id, author_id=b, body="um", mark="accepted"),
        Comment(post_id=p2.id, author_id=b, body="dois", mark="accepted"),
    )


@pytest.mark.parametrize(
    "extra", [{"target_type": "group"}, {"reason": "chato"}, {"status": "pending"}]
)
async def test_report_invalid_enum_rejected(ana, extra):
    uid = await _user_id("ana@example.com")
    values = {"target_type": "post", "reason": "spam", **extra}
    await _commit_fails(Report(reporter_id=uid, target_id=uuid4(), **values))


async def test_report_defaults_to_open(ana):
    uid = await _user_id("ana@example.com")
    report = Report(reporter_id=uid, target_type="user", target_id=uuid4(), reason="menor")
    await _commit(report)
    async with SessionLocal() as s:
        assert (await s.get(Report, report.id)).status == "open"


async def test_report_duplicate_same_reporter_and_target_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    target = uuid4()
    await _commit(Report(reporter_id=a, target_type="post", target_id=target, reason="spam"))
    await _commit_fails(Report(reporter_id=a, target_type="post", target_id=target, reason="abuso"))
    # Outro denunciante e outro tipo de alvo continuam permitidos.
    await _commit(
        Report(reporter_id=b, target_type="post", target_id=target, reason="spam"),
        Report(reporter_id=a, target_type="comment", target_id=target, reason="spam"),
    )


async def test_support_answer_saved_duplicates_rejected(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    post = await _post(a, kind="question")
    await _commit(
        PostSupport(user_id=b, post_id=post.id),
        PostAnswer(user_id=b, post_id=post.id, choice_index=1),
        SavedPost(user_id=b, post_id=post.id),
    )
    await _commit_fails(PostSupport(user_id=b, post_id=post.id))
    await _commit_fails(PostAnswer(user_id=b, post_id=post.id, choice_index=2))
    await _commit_fails(SavedPost(user_id=b, post_id=post.id))


async def test_attachment_file_is_unique_and_position_is_per_post(ana):
    a = await _user_id("ana@example.com")
    files = [
        File(owner_id=a, storage_key=f"k{i}", mime="image/png", size_bytes=1, sha256="0" * 64)
        for i in range(2)
    ]
    await _commit(*files)
    p1, p2 = await _post(a), await _post(a)
    await _commit(PostAttachment(post_id=p1.id, file_id=files[0].id, position=0))
    # O mesmo arquivo nao entra em dois posts.
    await _commit_fails(PostAttachment(post_id=p2.id, file_id=files[0].id, position=0))
    # A posicao e unica dentro do post.
    await _commit_fails(PostAttachment(post_id=p1.id, file_id=files[1].id, position=0))
    await _commit(PostAttachment(post_id=p1.id, file_id=files[1].id, position=1))


async def test_material_from_same_post_and_subject_rejected(ana, catalog):
    a = await _user_id("ana@example.com")
    post = await _post(a)

    def make(**extra):
        return Material(
            user_id=a,
            subject_id=catalog["subject_id"],
            kind="note",
            title="t",
            origin="post",
            source_post_id=post.id,
            **extra,
        )

    await _commit(make(source_position=0))
    await _commit_fails(make(source_position=0))
    # Um material por anexo: posicoes diferentes do mesmo post na mesma materia convivem.
    await _commit(make(source_position=1))
    # Material salvo de post sempre tem posicao (NULL escaparia do indice unico).
    await _commit_fails(make())


async def test_materials_without_source_post_are_not_unique(ana, catalog):
    a = await _user_id("ana@example.com")
    rows = [
        Material(user_id=a, subject_id=catalog["subject_id"], kind="note", title="t")
        for _ in range(2)
    ]
    await _commit(*rows)


async def test_materials_origin_default_own(ana, catalog):
    a = await _user_id("ana@example.com")
    material = Material(user_id=a, subject_id=catalog["subject_id"], kind="note", title="t")
    await _commit(material)
    async with SessionLocal() as s:
        row = await s.get(Material, material.id)
        assert (row.origin, row.source_post_id, row.source_label) == ("own", None, None)


async def test_materials_invalid_origin_rejected(ana, catalog):
    a = await _user_id("ana@example.com")
    await _commit_fails(
        Material(user_id=a, subject_id=catalog["subject_id"], kind="note", title="t", origin="web")
    )


async def test_deleting_post_nulls_material_source(ana, bia, catalog):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    post = await _post(a)
    material = Material(
        user_id=b,
        subject_id=catalog["subject_id"],
        kind="note",
        title="copia",
        origin="post",
        source_post_id=post.id,
        source_label="@ana",
        source_position=0,
    )
    await _commit(material)
    async with SessionLocal() as s:
        await s.execute(delete(Post).where(Post.id == post.id))
        await s.commit()
    async with SessionLocal() as s:
        row = await s.get(Material, material.id)
        assert row is not None
        assert row.source_post_id is None
        assert row.origin == "post"


async def test_deleting_user_cascades_social_rows(ana, bia):
    a, b = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    post = await _post(a, kind="question")
    parent = Comment(post_id=post.id, author_id=a, body="topo")
    await _commit(parent)
    await _commit(
        Comment(post_id=post.id, author_id=a, parent_id=parent.id, body="resposta"),
        Follow(follower_id=a, followee_id=b, status="accepted"),
        Block(blocker_id=a, blocked_id=b),
        PostSupport(user_id=a, post_id=post.id),
        PostAnswer(user_id=a, post_id=post.id, choice_index=0),
        SavedPost(user_id=a, post_id=post.id),
        Report(reporter_id=a, target_type="user", target_id=b, reason="outro"),
    )
    async with SessionLocal() as s:
        await s.execute(delete(User).where(User.id == a))
        await s.commit()
    async with SessionLocal() as s:
        for model in (
            Post,
            Comment,
            Follow,
            Block,
            PostSupport,
            PostAnswer,
            SavedPost,
            Report,
        ):
            assert (await s.scalars(select(model))).all() == [], model.__name__


async def test_deleting_parent_comment_cascades_to_replies(ana):
    a = await _user_id("ana@example.com")
    post = await _post(a)
    parent = Comment(post_id=post.id, author_id=a, body="topo")
    await _commit(parent)
    await _commit(Comment(post_id=post.id, author_id=a, parent_id=parent.id, body="r"))
    async with SessionLocal() as s:
        await s.execute(delete(Comment).where(Comment.id == parent.id))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.scalars(select(Comment))).all() == []


async def test_deleting_subject_nulls_post_subject(ana, catalog):
    a = await _user_id("ana@example.com")
    post = await _post(a, subject_id=catalog["subject_id"], topic_id=catalog["topic_id"])
    async with SessionLocal() as s:
        await s.execute(text("DELETE FROM subjects"))
        await s.commit()
    async with SessionLocal() as s:
        row = await s.get(Post, post.id)
        assert (row.subject_id, row.topic_id) == (None, None)


async def test_user_new_columns_defaults(ana):
    async with SessionLocal() as s:
        user = (await s.scalars(select(User))).one()
        assert user.interests == []
        assert user.search_text is None
        assert user.avatar_file_id is None


async def test_unaccent_and_trgm_available():
    async with SessionLocal() as s:
        assert await s.scalar(text("SELECT unaccent('função')")) == "funcao"
        assert await s.scalar(text("SELECT similarity('abc', 'abc')")) == 1


async def test_indexes_declared_on_models():
    async with engine.connect() as conn:
        rows = await conn.execute(text("SELECT indexname, indexdef FROM pg_indexes"))
        defs = {name: definition for name, definition in rows}
    assert "gin_trgm_ops" in defs["ix_posts_search_trgm"]
    assert "WHERE" in defs["uq_comments_one_accepted"]
    assert "UNIQUE" in defs["uq_comments_one_accepted"]
    assert "UNIQUE" in defs["uq_materials_post_per_subject"]
    assert (
        "(user_id, source_post_id, subject_id, source_position)"
        in defs["uq_materials_post_per_subject"]
    )
    for name, columns in (
        ("uq_posts_author_client", "(author_id, client_id)"),
        ("uq_ai_messages_conversation_client", "(conversation_id, client_id)"),
        ("uq_ai_usage_user_client", "(user_id, client_id)"),
    ):
        assert "UNIQUE" in defs[name] and columns in defs[name]
        assert "client_id IS NOT NULL" in defs[name]
    usage = defs["uq_ai_usage_user_client"]
    assert "reserved" in usage and "settled" in usage and "released" not in usage
    assert "WHERE (source_post_id IS NOT NULL)" in defs["uq_materials_post_per_subject"]
    assert "created_at DESC" in defs["ix_posts_author_created"]
    assert "created_at DESC" in defs["ix_posts_created"]
    assert {
        "ix_follows_followee_status",
        "ix_blocks_blocked",
        "ix_comments_post_created",
        "ix_reports_target",
    } <= set(defs)


@pytest.mark.parametrize(
    ("name", "columns"),
    [
        ("ix_post_supports_post", "post_supports USING btree (post_id)"),
        ("ix_post_answers_post", "post_answers USING btree (post_id)"),
        ("ix_comments_parent_created", "comments USING btree (parent_id, created_at, id)"),
        ("ix_users_avatar_file", "users USING btree (avatar_file_id)"),
    ],
)
async def test_counter_reply_and_avatar_indexes_exist(name, columns):
    async with engine.connect() as conn:
        definition = await conn.scalar(
            text("SELECT indexdef FROM pg_indexes WHERE indexname = :name"), {"name": name}
        )
    assert definition is not None, f"falta o indice {name}"
    assert columns in definition
