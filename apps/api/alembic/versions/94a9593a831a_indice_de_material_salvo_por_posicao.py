"""indice de material salvo por posicao do anexo

Salvar um post na materia cria um material por anexo: o indice unico passa a incluir a
posicao do anexo (`source_position`), e o CHECK garante que todo material salvo de post tem
posicao (NULL escaparia do indice).

Revision ID: 94a9593a831a
Revises: 34b3ecf3587d
Create Date: 2026-12-23 13:07:44.707612

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '94a9593a831a'
down_revision: Union[str, Sequence[str], None] = '34b3ecf3587d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('materials', sa.Column('source_position', sa.SmallInteger(), nullable=True))
    # O indice antigo ja garantia um material por (usuario, post, materia): posicao 0 e segura.
    op.execute("UPDATE materials SET source_position = 0 WHERE source_post_id IS NOT NULL")
    op.create_check_constraint(
        'ck_materials_source_position',
        'materials',
        'source_post_id IS NULL OR source_position IS NOT NULL',
    )
    op.drop_index('uq_materials_post_per_subject', table_name='materials')
    op.create_index(
        'uq_materials_post_per_subject',
        'materials',
        ['user_id', 'source_post_id', 'subject_id', 'source_position'],
        unique=True,
        postgresql_where=sa.text('source_post_id IS NOT NULL'),
    )


def downgrade() -> None:
    """Downgrade schema.

    Recria o indice antigo (um material por usuario, post e materia). So funciona se nenhum
    post foi salvo com mais de um anexo na mesma materia: havendo duplicatas, o CREATE INDEX
    falha e o downgrade para, sem apagar dados. Quem precisar voltar decide o que fazer com
    esses materiais antes.
    """
    op.drop_index('uq_materials_post_per_subject', table_name='materials')
    op.create_index(
        'uq_materials_post_per_subject',
        'materials',
        ['user_id', 'source_post_id', 'subject_id'],
        unique=True,
        postgresql_where=sa.text('source_post_id IS NOT NULL'),
    )
    op.drop_constraint('ck_materials_source_position', 'materials', type_='check')
    op.drop_column('materials', 'source_position')
