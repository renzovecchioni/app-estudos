"""indices da rede

So indices (nenhum dado muda): contadores de apoio e resposta por post, respostas de um
comentario em ordem e a busca de quem usa um arquivo como foto de perfil.

Revision ID: 3ac742466ce8
Revises: 94a9593a831a
Create Date: 2026-12-24 10:18:01.688440

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '3ac742466ce8'
down_revision: Union[str, Sequence[str], None] = '94a9593a831a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_index('ix_comments_parent_created', 'comments', ['parent_id', 'created_at', 'id'], unique=False)
    op.create_index('ix_post_answers_post', 'post_answers', ['post_id'], unique=False)
    op.create_index('ix_post_supports_post', 'post_supports', ['post_id'], unique=False)
    op.create_index('ix_users_avatar_file', 'users', ['avatar_file_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('ix_users_avatar_file', table_name='users')
    op.drop_index('ix_post_supports_post', table_name='post_supports')
    op.drop_index('ix_post_answers_post', table_name='post_answers')
    op.drop_index('ix_comments_parent_created', table_name='comments')
