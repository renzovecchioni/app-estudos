"""comunidades

Esquema da Fase 5: comunidades, membros, convites, canais, mensagens (anexos, reacoes e
mencoes), `posts.community_id`, material salvo de mensagem e denuncia de mensagem.

A extensao `pg_trgm` (indice GIN da busca) ja foi criada pela migration da rede.

Revision ID: c41d8e7a5b92
Revises: 3ac742466ce8
Create Date: 2026-12-24 14:05:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'c41d8e7a5b92'
down_revision: Union[str, Sequence[str], None] = '3ac742466ce8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

CATEGORIES = "('enem','vestibular','concurso','faculdade','escola','idiomas','tecnologia','outro')"
REACTION_CODES = "('like','heart','laugh','party','think','check')"


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('communities',
    sa.Column('name', sa.String(length=60), nullable=False),
    sa.Column('description', sa.String(length=500), nullable=True),
    sa.Column('category', sa.String(length=12), nullable=False),
    sa.Column('visibility', sa.String(length=7), nullable=False),
    sa.Column('join_policy', sa.String(length=8), nullable=False),
    sa.Column('image_file_id', sa.Uuid(), nullable=True),
    sa.Column('created_by', sa.Uuid(), nullable=True),
    sa.Column('search_text', sa.String(length=200), nullable=True),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("visibility IN ('public','private')", name='ck_communities_visibility'),
    sa.CheckConstraint("join_policy IN ('open','approval','invite')", name='ck_communities_join_policy'),
    sa.CheckConstraint("(visibility = 'private' AND join_policy = 'invite') OR (visibility = 'public' AND join_policy IN ('open','approval'))", name='ck_communities_policy_matches'),
    sa.CheckConstraint(f"category IN {CATEGORIES}", name='ck_communities_category'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['image_file_id'], ['files.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_communities_image_file', 'communities', ['image_file_id'], unique=False)
    op.create_index('ix_communities_search_trgm', 'communities', ['search_text'], unique=False, postgresql_using='gin', postgresql_ops={'search_text': 'gin_trgm_ops'})
    op.create_index('ix_communities_visibility_deleted', 'communities', ['visibility', 'deleted_at'], unique=False)
    op.create_table('community_members',
    sa.Column('community_id', sa.Uuid(), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('role', sa.String(length=10), nullable=False),
    sa.Column('status', sa.String(length=7), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("role IN ('admin','moderator','member')", name='ck_cm_role'),
    sa.CheckConstraint("status IN ('active','pending','banned')", name='ck_cm_status'),
    sa.ForeignKeyConstraint(['community_id'], ['communities.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('community_id', 'user_id')
    )
    op.create_index('ix_cm_community_status_role', 'community_members', ['community_id', 'status', 'role'], unique=False)
    op.create_index('ix_cm_user_status', 'community_members', ['user_id', 'status'], unique=False)
    op.create_table('invitations',
    sa.Column('community_id', sa.Uuid(), nullable=False),
    sa.Column('inviter_id', sa.Uuid(), nullable=False),
    sa.Column('invitee_id', sa.Uuid(), nullable=False),
    sa.Column('status', sa.String(length=8), nullable=False),
    sa.Column('responded_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("status IN ('pending','accepted','declined','revoked')", name='ck_invitations_status'),
    sa.CheckConstraint('inviter_id <> invitee_id', name='ck_invitations_not_self'),
    sa.ForeignKeyConstraint(['community_id'], ['communities.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['invitee_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['inviter_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_invitations_invitee_status', 'invitations', ['invitee_id', 'status'], unique=False)
    op.create_index('uq_invitations_one_pending', 'invitations', ['community_id', 'invitee_id'], unique=True, postgresql_where=sa.text("status = 'pending'"))
    op.create_table('channels',
    sa.Column('community_id', sa.Uuid(), nullable=False),
    sa.Column('name', sa.String(length=40), nullable=False),
    sa.Column('name_key', sa.String(length=40), nullable=False),
    sa.Column('topic', sa.String(length=200), nullable=True),
    sa.Column('visibility', sa.String(length=7), nullable=False),
    sa.Column('created_by', sa.Uuid(), nullable=True),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("visibility IN ('public','private')", name='ck_channels_visibility'),
    sa.ForeignKeyConstraint(['community_id'], ['communities.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('uq_channels_name', 'channels', ['community_id', 'name_key'], unique=True, postgresql_where=sa.text('deleted_at IS NULL'))
    op.create_table('channel_members',
    sa.Column('channel_id', sa.Uuid(), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['channel_id'], ['channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('channel_id', 'user_id')
    )
    op.create_table('messages',
    sa.Column('channel_id', sa.Uuid(), nullable=False),
    sa.Column('author_id', sa.Uuid(), nullable=False),
    sa.Column('body', sa.Text(), nullable=True),
    sa.Column('reply_to_id', sa.Uuid(), nullable=True),
    sa.Column('question_id', sa.Uuid(), nullable=True),
    sa.Column('hidden_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('deleted_by', sa.Uuid(), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['author_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['channel_id'], ['channels.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['deleted_by'], ['users.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['question_id'], ['questions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['reply_to_id'], ['messages.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_messages_author', 'messages', ['author_id'], unique=False)
    op.create_index('ix_messages_channel_created', 'messages', ['channel_id', sa.literal_column('created_at DESC'), sa.literal_column('id DESC')], unique=False)
    op.create_table('message_attachments',
    sa.Column('message_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.SmallInteger(), autoincrement=False, nullable=False),
    sa.Column('file_id', sa.Uuid(), nullable=False),
    # Sem CASCADE e com checagem adiada: ver o comentario no modelo.
    sa.ForeignKeyConstraint(['file_id'], ['files.id'], deferrable=True, initially='DEFERRED'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'position'),
    sa.UniqueConstraint('file_id')
    )
    op.create_table('message_reactions',
    sa.Column('message_id', sa.Uuid(), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('code', sa.String(length=8), nullable=False),
    sa.CheckConstraint(f"code IN {REACTION_CODES}", name='ck_reactions_code'),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id', 'code')
    )
    op.create_table('message_mentions',
    sa.Column('message_id', sa.Uuid(), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.ForeignKeyConstraint(['message_id'], ['messages.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'user_id')
    )

    # Post publicado numa comunidade.
    op.add_column('posts', sa.Column('community_id', sa.Uuid(), nullable=True))
    op.create_foreign_key('posts_community_id_fkey', 'posts', 'communities', ['community_id'], ['id'], ondelete='SET NULL')
    op.create_index('ix_posts_community_created', 'posts', ['community_id', sa.literal_column('created_at DESC')], unique=False)

    # Material salvo de uma mensagem de canal.
    op.add_column('materials', sa.Column('source_message_id', sa.Uuid(), nullable=True))
    op.create_foreign_key('materials_source_message_id_fkey', 'materials', 'messages', ['source_message_id'], ['id'], ondelete='SET NULL')
    op.drop_constraint('ck_materials_origin', 'materials', type_='check')
    op.create_check_constraint('ck_materials_origin', 'materials', "origin IN ('own','post','message')")
    op.create_check_constraint('ck_materials_message_position', 'materials', 'source_message_id IS NULL OR source_position IS NOT NULL')
    op.create_check_constraint('ck_materials_one_source', 'materials', 'source_post_id IS NULL OR source_message_id IS NULL')
    op.create_index('uq_materials_message_per_subject', 'materials', ['user_id', 'source_message_id', 'subject_id', 'source_position'], unique=True, postgresql_where=sa.text('source_message_id IS NOT NULL'))

    # Denuncia de mensagem.
    op.drop_constraint('ck_reports_target_type', 'reports', type_='check')
    op.create_check_constraint('ck_reports_target_type', 'reports', "target_type IN ('post', 'comment', 'user', 'message')")


def downgrade() -> None:
    """Downgrade schema.

    Nao apaga dado das tabelas que ja existiam antes: materiais copiados de mensagem viram
    materiais proprios (a copia fica, so perde a origem) e a volta falha, com mensagem clara, se
    ainda houver denuncia de mensagem (o operador decide o que fazer com ela).
    """
    bind = op.get_bind()
    pending = bind.execute(sa.text("SELECT count(*) FROM reports WHERE target_type = 'message'")).scalar()
    if pending:
        raise RuntimeError(
            f"{pending} denuncia(s) de mensagem em `reports`: resolva ou exporte antes de voltar "
            "a migration (o downgrade nao apaga dados de tabelas antigas)."
        )

    op.drop_constraint('ck_reports_target_type', 'reports', type_='check')
    op.create_check_constraint('ck_reports_target_type', 'reports', "target_type IN ('post', 'comment', 'user')")

    op.drop_index('uq_materials_message_per_subject', table_name='materials')
    op.drop_constraint('ck_materials_one_source', 'materials', type_='check')
    op.drop_constraint('ck_materials_message_position', 'materials', type_='check')
    op.drop_constraint('ck_materials_origin', 'materials', type_='check')
    op.execute("UPDATE materials SET origin = 'own' WHERE origin = 'message'")
    op.create_check_constraint('ck_materials_origin', 'materials', "origin IN ('own','post')")
    op.drop_constraint('materials_source_message_id_fkey', 'materials', type_='foreignkey')
    op.drop_column('materials', 'source_message_id')

    op.drop_index('ix_posts_community_created', table_name='posts')
    op.drop_constraint('posts_community_id_fkey', 'posts', type_='foreignkey')
    op.drop_column('posts', 'community_id')

    op.drop_table('message_mentions')
    op.drop_table('message_reactions')
    op.drop_table('message_attachments')
    op.drop_index('ix_messages_channel_created', table_name='messages')
    op.drop_index('ix_messages_author', table_name='messages')
    op.drop_table('messages')
    op.drop_table('channel_members')
    op.drop_index('uq_channels_name', table_name='channels', postgresql_where=sa.text('deleted_at IS NULL'))
    op.drop_table('channels')
    op.drop_index('uq_invitations_one_pending', table_name='invitations', postgresql_where=sa.text("status = 'pending'"))
    op.drop_index('ix_invitations_invitee_status', table_name='invitations')
    op.drop_table('invitations')
    op.drop_index('ix_cm_user_status', table_name='community_members')
    op.drop_index('ix_cm_community_status_role', table_name='community_members')
    op.drop_table('community_members')
    op.drop_index('ix_communities_visibility_deleted', table_name='communities')
    op.drop_index('ix_communities_search_trgm', table_name='communities', postgresql_using='gin', postgresql_ops={'search_text': 'gin_trgm_ops'})
    op.drop_index('ix_communities_image_file', table_name='communities')
    op.drop_table('communities')
