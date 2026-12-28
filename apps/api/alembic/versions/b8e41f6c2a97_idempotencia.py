"""idempotencia

Chave de idempotencia escolhida pelo app (`client_id`) em `posts`, `ai_messages` e `ai_usage`, com
indices unicos parciais. Aditiva: as linhas antigas ficam com NULL, fora dos indices.

Revision ID: b8e41f6c2a97
Revises: f2b7a49d1c68
Create Date: 2026-12-27 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b8e41f6c2a97'
down_revision: Union[str, Sequence[str], None] = 'f2b7a49d1c68'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('posts', sa.Column('client_id', sa.Uuid(), nullable=True))
    op.create_index(
        'uq_posts_author_client',
        'posts',
        ['author_id', 'client_id'],
        unique=True,
        postgresql_where=sa.text('client_id IS NOT NULL'),
    )
    op.add_column('ai_messages', sa.Column('client_id', sa.Uuid(), nullable=True))
    op.create_index(
        'uq_ai_messages_conversation_client',
        'ai_messages',
        ['conversation_id', 'client_id'],
        unique=True,
        postgresql_where=sa.text('client_id IS NOT NULL'),
    )
    op.add_column('ai_usage', sa.Column('client_id', sa.Uuid(), nullable=True))
    op.create_index(
        'uq_ai_usage_user_client',
        'ai_usage',
        ['user_id', 'client_id'],
        unique=True,
        postgresql_where=sa.text("client_id IS NOT NULL AND status IN ('reserved','settled')"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('uq_ai_usage_user_client', table_name='ai_usage')
    op.drop_column('ai_usage', 'client_id')
    op.drop_index('uq_ai_messages_conversation_client', table_name='ai_messages')
    op.drop_column('ai_messages', 'client_id')
    op.drop_index('uq_posts_author_client', table_name='posts')
    op.drop_column('posts', 'client_id')
