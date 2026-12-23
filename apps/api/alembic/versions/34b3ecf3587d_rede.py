"""rede

Revision ID: 34b3ecf3587d
Revises: d612e1493c35
Create Date: 2026-12-23 10:29:38.703854

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# Texto de busca dos perfis ja existentes: nome e usuario, minusculos e sem acento. A escrita do
# perfil (service) passa a manter a coluna dali em diante.
BACKFILL_SEARCH_TEXT_SQL = """
UPDATE users
SET search_text = left(
    trim(lower(unaccent(coalesce(display_name, '') || ' ' || coalesce(username, '')))), 400
)
WHERE username IS NOT NULL OR display_name IS NOT NULL
"""

# revision identifiers, used by Alembic.
revision: str = '34b3ecf3587d'
down_revision: Union[str, Sequence[str], None] = 'd612e1493c35'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # Busca da rede: similaridade (indice GIN trigram) e comparacao sem acento.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute("CREATE EXTENSION IF NOT EXISTS unaccent")
    op.create_table('blocks',
    sa.Column('blocker_id', sa.Uuid(), nullable=False),
    sa.Column('blocked_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('blocker_id <> blocked_id', name='ck_blocks_not_self'),
    sa.ForeignKeyConstraint(['blocked_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['blocker_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('blocker_id', 'blocked_id')
    )
    op.create_index('ix_blocks_blocked', 'blocks', ['blocked_id'], unique=False)
    op.create_table('follows',
    sa.Column('follower_id', sa.Uuid(), nullable=False),
    sa.Column('followee_id', sa.Uuid(), nullable=False),
    sa.Column('status', sa.String(length=10), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("status IN ('pending', 'accepted')", name='ck_follows_status'),
    sa.CheckConstraint('follower_id <> followee_id', name='ck_follows_not_self'),
    sa.ForeignKeyConstraint(['followee_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['follower_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('follower_id', 'followee_id')
    )
    op.create_index('ix_follows_followee_status', 'follows', ['followee_id', 'status'], unique=False)
    op.create_table('reports',
    sa.Column('reporter_id', sa.Uuid(), nullable=False),
    sa.Column('target_type', sa.String(length=10), nullable=False),
    sa.Column('target_id', sa.Uuid(), nullable=False),
    sa.Column('reason', sa.String(length=16), nullable=False),
    sa.Column('details', sa.String(length=500), nullable=True),
    sa.Column('status', sa.String(length=10), server_default='open', nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("reason IN ('spam', 'abuso', 'inadequado', 'menor', 'outro')", name='ck_reports_reason'),
    sa.CheckConstraint("status IN ('open', 'dismissed', 'actioned')", name='ck_reports_status'),
    sa.CheckConstraint("target_type IN ('post', 'comment', 'user')", name='ck_reports_target_type'),
    sa.ForeignKeyConstraint(['reporter_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('reporter_id', 'target_type', 'target_id', name='uq_reports_reporter_target')
    )
    op.create_index('ix_reports_target', 'reports', ['target_type', 'target_id'], unique=False)
    op.create_table('posts',
    sa.Column('author_id', sa.Uuid(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('title', sa.String(length=120), nullable=True),
    sa.Column('body', sa.Text(), nullable=True),
    sa.Column('visibility', sa.String(length=16), nullable=False),
    sa.Column('subject_id', sa.Uuid(), nullable=True),
    sa.Column('topic_id', sa.Uuid(), nullable=True),
    sa.Column('question', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('achievement', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('search_text', sa.String(length=400), nullable=True),
    sa.Column('hidden_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('text','doubt','question','summary','material','achievement','routine')", name='ck_posts_kind'),
    sa.CheckConstraint("visibility IN ('public', 'followers')", name='ck_posts_visibility'),
    sa.ForeignKeyConstraint(['author_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['subject_id'], ['subjects.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['topic_id'], ['topics.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_posts_author_created', 'posts', ['author_id', sa.literal_column('created_at DESC'), sa.literal_column('id DESC')], unique=False)
    op.create_index('ix_posts_created', 'posts', [sa.literal_column('created_at DESC'), sa.literal_column('id DESC')], unique=False)
    op.create_index('ix_posts_search_trgm', 'posts', ['search_text'], unique=False, postgresql_using='gin', postgresql_ops={'search_text': 'gin_trgm_ops'})
    op.create_table('comments',
    sa.Column('post_id', sa.Uuid(), nullable=False),
    sa.Column('author_id', sa.Uuid(), nullable=False),
    sa.Column('parent_id', sa.Uuid(), nullable=True),
    sa.Column('body', sa.Text(), nullable=False),
    sa.Column('mark', sa.String(length=10), nullable=True),
    sa.Column('hidden_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("mark IN ('helpful', 'accepted')", name='ck_comments_mark'),
    sa.ForeignKeyConstraint(['author_id'], ['users.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['parent_id'], ['comments.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['post_id'], ['posts.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_comments_post_created', 'comments', ['post_id', 'created_at'], unique=False)
    op.create_index('uq_comments_one_accepted', 'comments', ['post_id'], unique=True, postgresql_where=sa.text("mark = 'accepted'"))
    op.create_table('post_answers',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('post_id', sa.Uuid(), nullable=False),
    sa.Column('choice_index', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['post_id'], ['posts.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'post_id')
    )
    op.create_table('post_attachments',
    sa.Column('post_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.SmallInteger(), autoincrement=False, nullable=False),
    sa.Column('file_id', sa.Uuid(), nullable=False),
    sa.ForeignKeyConstraint(['file_id'], ['files.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['post_id'], ['posts.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('post_id', 'position'),
    sa.UniqueConstraint('file_id')
    )
    op.create_table('post_supports',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('post_id', sa.Uuid(), nullable=False),
    sa.ForeignKeyConstraint(['post_id'], ['posts.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'post_id')
    )
    op.create_table('saved_posts',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('post_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['post_id'], ['posts.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'post_id')
    )
    op.add_column('materials', sa.Column('origin', sa.String(length=10), server_default='own', nullable=False))
    op.add_column('materials', sa.Column('source_post_id', sa.Uuid(), nullable=True))
    op.add_column('materials', sa.Column('source_label', sa.String(length=100), nullable=True))
    op.create_index('uq_materials_post_per_subject', 'materials', ['user_id', 'source_post_id', 'subject_id'], unique=True, postgresql_where=sa.text('source_post_id IS NOT NULL'))
    op.create_foreign_key(
        'materials_source_post_id_fkey', 'materials', 'posts', ['source_post_id'], ['id'],
        ondelete='SET NULL',
    )
    op.create_check_constraint("ck_materials_origin", "materials", "origin IN ('own','post')")
    op.add_column('users', sa.Column('avatar_file_id', sa.Uuid(), nullable=True))
    op.add_column('users', sa.Column('interests', postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'[]'::jsonb"), nullable=False))
    op.add_column('users', sa.Column('search_text', sa.String(length=400), nullable=True))
    op.create_foreign_key('fk_users_avatar_file_id', 'users', 'files', ['avatar_file_id'], ['id'], ondelete='SET NULL')
    op.execute(BACKFILL_SEARCH_TEXT_SQL)


def downgrade() -> None:
    """Downgrade schema."""
    # As extensoes pg_trgm e unaccent ficam: outras partes do banco podem passar a usa-las.
    op.drop_constraint('fk_users_avatar_file_id', 'users', type_='foreignkey')
    op.drop_column('users', 'search_text')
    op.drop_column('users', 'interests')
    op.drop_column('users', 'avatar_file_id')
    op.drop_constraint("ck_materials_origin", "materials", type_="check")
    op.drop_constraint('materials_source_post_id_fkey', 'materials', type_='foreignkey')
    op.drop_index('uq_materials_post_per_subject', table_name='materials')
    op.drop_column('materials', 'source_label')
    op.drop_column('materials', 'source_post_id')
    op.drop_column('materials', 'origin')
    op.drop_table('saved_posts')
    op.drop_table('post_supports')
    op.drop_table('post_attachments')
    op.drop_table('post_answers')
    op.drop_index('uq_comments_one_accepted', table_name='comments')
    op.drop_index('ix_comments_post_created', table_name='comments')
    op.drop_table('comments')
    op.drop_index('ix_posts_search_trgm', table_name='posts')
    op.drop_index('ix_posts_created', table_name='posts')
    op.drop_index('ix_posts_author_created', table_name='posts')
    op.drop_table('posts')
    op.drop_index('ix_reports_target', table_name='reports')
    op.drop_table('reports')
    op.drop_index('ix_follows_followee_status', table_name='follows')
    op.drop_table('follows')
    op.drop_index('ix_blocks_blocked', table_name='blocks')
    op.drop_table('blocks')
