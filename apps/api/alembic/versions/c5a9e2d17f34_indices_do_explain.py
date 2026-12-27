"""indices apontados pelo EXPLAIN (Fase 7)

Revision ID: c5a9e2d17f34
Revises: b8e41f6c2a97
Create Date: 2026-12-27

Medicoes em docs/validacao/2026-12-fase-7.md, secao "Consultas". `pg_trgm` ja foi criada na
migration da Rede.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "c5a9e2d17f34"
down_revision: str | Sequence[str] | None = "b8e41f6c2a97"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index("ix_materials_file", "materials", ["file_id"])
    op.create_index(
        "ix_cm_status_community_user",
        "community_members",
        ["status", "community_id", "user_id"],
    )
    op.create_index(
        "ix_users_search_trgm",
        "users",
        ["search_text"],
        postgresql_using="gin",
        postgresql_ops={"search_text": "gin_trgm_ops"},
    )
    op.create_index("ix_questions_topic_covering", "questions", ["topic_id", "id"])


def downgrade() -> None:
    op.drop_index("ix_questions_topic_covering", table_name="questions")
    op.drop_index("ix_users_search_trgm", table_name="users")
    op.drop_index("ix_cm_status_community_user", table_name="community_members")
    op.drop_index("ix_materials_file", table_name="materials")
