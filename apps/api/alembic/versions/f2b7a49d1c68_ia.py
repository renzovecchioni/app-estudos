"""ia

Esquema da Fase 6: consentimento e preferencias de IA, Tutor (conversas, mensagens e anexos),
uso e cota, geracao de material, gravacao de aula com trechos transcritos e a fila `jobs`.
Tambem abre `materials.kind` (`mindmap`, `exercises`) e `materials.origin` (`ai`, `recording`) e
marca o que veio da IA em `materials`, `flashcards` e `posts`.

Revision ID: f2b7a49d1c68
Revises: c41d8e7a5b92
Create Date: 2026-12-24 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'f2b7a49d1c68'
down_revision: Union[str, Sequence[str], None] = 'c41d8e7a5b92'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

JOB_STATUSES = "('queued','running','done','failed','cancelled')"
USAGE_KINDS = "('chat','generation','recording','repair')"
USAGE_STATUSES = "('reserved','settled','failed','released')"
GENERATION_KINDS = "('summary','flashcards','mindmap','exercises','simulado','guide','exam_review')"
GENERATION_STATUSES = "('queued','running','ready','failed','saved','cancelled')"
RECORDING_STATUSES = "('created','queued','transcribing','summarizing','ready','failed')"


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('jobs',
    sa.Column('kind', sa.String(length=40), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('payload', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('status', sa.String(length=9), server_default='queued', nullable=False),
    sa.Column('attempts', sa.SmallInteger(), server_default='0', nullable=False),
    sa.Column('max_attempts', sa.SmallInteger(), server_default='3', nullable=False),
    sa.Column('run_after', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('locked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('locked_by', sa.String(length=80), nullable=True),
    sa.Column('last_error', sa.String(length=500), nullable=True),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint(f"status IN {JOB_STATUSES}", name='ck_jobs_status'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_jobs_claim', 'jobs', ['status', 'run_after'], unique=False)
    op.create_index('ix_jobs_user_status', 'jobs', ['user_id', 'status'], unique=False)

    op.create_table('ai_consents',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('terms_version', sa.String(length=20), nullable=False),
    sa.Column('accepted_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('use_history', sa.Boolean(), server_default='false', nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id')
    )
    op.create_table('ai_preferences',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('styles', postgresql.JSONB(astext_type=sa.Text()), server_default='[]', nullable=False),
    sa.Column('education_level', sa.String(length=12), nullable=True),
    sa.Column('notes', sa.String(length=300), nullable=True),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id')
    )
    op.create_table('ai_usage',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('kind', sa.String(length=10), nullable=False),
    sa.Column('status', sa.String(length=8), nullable=False),
    sa.Column('model', sa.String(length=60), nullable=True),
    sa.Column('tier', sa.String(length=10), nullable=False),
    sa.Column('est_tokens', sa.Integer(), server_default='0', nullable=False),
    sa.Column('input_tokens', sa.Integer(), server_default='0', nullable=False),
    sa.Column('output_tokens', sa.Integer(), server_default='0', nullable=False),
    sa.Column('est_minutes', sa.Integer(), server_default='0', nullable=False),
    sa.Column('minutes', sa.Integer(), server_default='0', nullable=False),
    sa.Column('cost_micros', sa.BigInteger(), nullable=True),
    sa.Column('ref_type', sa.String(length=20), nullable=True),
    sa.Column('ref_id', sa.Uuid(), nullable=True),
    sa.Column('local_day', sa.Date(), nullable=False),
    sa.Column('local_month', sa.Date(), nullable=False),
    sa.Column('settled_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint(f"kind IN {USAGE_KINDS}", name='ck_ai_usage_kind'),
    sa.CheckConstraint(f"status IN {USAGE_STATUSES}", name='ck_ai_usage_status'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_ai_usage_user_day', 'ai_usage', ['user_id', 'local_day'], unique=False)
    op.create_index('ix_ai_usage_user_month', 'ai_usage', ['user_id', 'local_month'], unique=False)
    op.create_index('ix_ai_usage_ref', 'ai_usage', ['ref_id'], unique=False)
    op.create_table('ai_conversations',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('subject_id', sa.Uuid(), nullable=True),
    sa.Column('question_id', sa.Uuid(), nullable=True),
    sa.Column('title', sa.String(length=80), nullable=False),
    sa.Column('message_count', sa.Integer(), server_default='0', nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['question_id'], ['questions.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['subject_id'], ['subjects.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_ai_conversations_user_updated', 'ai_conversations', ['user_id', 'updated_at'], unique=False)
    op.create_table('ai_messages',
    sa.Column('conversation_id', sa.Uuid(), nullable=False),
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('role', sa.String(length=9), nullable=False),
    sa.Column('content', sa.Text(), nullable=False),
    sa.Column('mode', sa.String(length=10), nullable=True),
    sa.Column('hint_level', sa.SmallInteger(), nullable=True),
    sa.Column('usage_id', sa.Uuid(), nullable=True),
    sa.Column('model', sa.String(length=60), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("role IN ('user','assistant')", name='ck_ai_messages_role'),
    sa.ForeignKeyConstraint(['conversation_id'], ['ai_conversations.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['usage_id'], ['ai_usage.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_ai_messages_conversation_created', 'ai_messages', ['conversation_id', 'created_at'], unique=False)
    # Cascata de usuario: as FKs para `users` e `ai_usage` procuram por estas colunas.
    op.create_index('ix_ai_messages_user', 'ai_messages', ['user_id'], unique=False)
    op.create_index('ix_ai_messages_usage', 'ai_messages', ['usage_id'], unique=False)
    op.create_table('ai_message_files',
    sa.Column('message_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.SmallInteger(), autoincrement=False, nullable=False),
    sa.Column('file_id', sa.Uuid(), nullable=False),
    # Sem CASCADE e com checagem adiada: ver o comentario no modelo.
    sa.ForeignKeyConstraint(['file_id'], ['files.id'], deferrable=True, initially='DEFERRED'),
    sa.ForeignKeyConstraint(['message_id'], ['ai_messages.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('message_id', 'position'),
    sa.UniqueConstraint('file_id', name='uq_ai_message_files_file')
    )
    op.create_table('ai_generations',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('subject_id', sa.Uuid(), nullable=False),
    sa.Column('topic_id', sa.Uuid(), nullable=True),
    sa.Column('kind', sa.String(length=12), nullable=False),
    sa.Column('params', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('source', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('status', sa.String(length=9), nullable=False),
    sa.Column('result', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('error_code', sa.String(length=40), nullable=True),
    sa.Column('usage_id', sa.Uuid(), nullable=True),
    sa.Column('saved_material_ids', postgresql.JSONB(astext_type=sa.Text()), server_default='[]', nullable=False),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint(f"kind IN {GENERATION_KINDS}", name='ck_ai_generations_kind'),
    sa.CheckConstraint(f"status IN {GENERATION_STATUSES}", name='ck_ai_generations_status'),
    sa.ForeignKeyConstraint(['subject_id'], ['subjects.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['topic_id'], ['topics.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['usage_id'], ['ai_usage.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_ai_generations_user_created', 'ai_generations', ['user_id', 'created_at'], unique=False)
    op.create_index('ix_ai_generations_usage', 'ai_generations', ['usage_id'], unique=False)
    op.create_table('recordings',
    sa.Column('user_id', sa.Uuid(), nullable=False),
    sa.Column('subject_id', sa.Uuid(), nullable=False),
    sa.Column('title', sa.String(length=120), nullable=False),
    sa.Column('status', sa.String(length=12), nullable=False),
    sa.Column('audio_file_id', sa.Uuid(), nullable=True),
    sa.Column('duration_ms', sa.Integer(), nullable=True),
    sa.Column('notes', postgresql.JSONB(astext_type=sa.Text()), server_default='[]', nullable=False),
    sa.Column('consent_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('consent_version', sa.String(length=20), nullable=False),
    sa.Column('retention_days', sa.SmallInteger(), nullable=False),
    sa.Column('delete_after', sa.DateTime(timezone=True), nullable=True),
    sa.Column('error_code', sa.String(length=40), nullable=True),
    sa.Column('usage_id', sa.Uuid(), nullable=True),
    sa.Column('output', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('language', sa.String(length=5), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint(f"status IN {RECORDING_STATUSES}", name='ck_recordings_status'),
    sa.CheckConstraint('retention_days IN (7,30,90)', name='ck_recordings_retention_days'),
    # Sem CASCADE e com checagem adiada: ver o comentario no modelo.
    sa.ForeignKeyConstraint(['audio_file_id'], ['files.id'], deferrable=True, initially='DEFERRED'),
    sa.ForeignKeyConstraint(['subject_id'], ['subjects.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['usage_id'], ['ai_usage.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('uq_recordings_audio_file', 'recordings', ['audio_file_id'], unique=True)
    op.create_index('ix_recordings_usage', 'recordings', ['usage_id'], unique=False)
    op.create_index('ix_recordings_user_created', 'recordings', ['user_id', 'created_at'], unique=False)
    op.create_table('recording_segments',
    sa.Column('recording_id', sa.Uuid(), nullable=False),
    sa.Column('idx', sa.Integer(), autoincrement=False, nullable=False),
    sa.Column('start_ms', sa.Integer(), nullable=False),
    sa.Column('end_ms', sa.Integer(), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('confidence', sa.REAL(), nullable=True),
    sa.Column('low_confidence', sa.Boolean(), server_default='false', nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['recordings.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('recording_id', 'idx')
    )
    # Uma gravacao e salva uma vez so em cada materia.
    op.create_table('recording_saves',
    sa.Column('recording_id', sa.Uuid(), nullable=False),
    sa.Column('subject_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['recording_id'], ['recordings.id'], name='fk_recording_saves_recording', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['subject_id'], ['subjects.id'], name='fk_recording_saves_subject', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('recording_id', 'subject_id', name='pk_recording_saves')
    )

    # O que veio da IA. `materials.kind` e `origin` ganham valores.
    op.add_column('materials', sa.Column('ai_generated', sa.Boolean(), server_default='false', nullable=False))
    op.add_column('flashcards', sa.Column('ai_generated', sa.Boolean(), server_default='false', nullable=False))
    op.add_column('posts', sa.Column('ai_generated', sa.Boolean(), server_default='false', nullable=False))
    # Nota salva de uma resposta do Tutor: um material por (mensagem, materia). Apagar a conversa
    # solta o vinculo (o material salvo continua).
    op.add_column('materials', sa.Column('source_ai_message_id', sa.Uuid(), nullable=True))
    op.create_foreign_key('fk_materials_source_ai_message', 'materials', 'ai_messages', ['source_ai_message_id'], ['id'], ondelete='SET NULL')
    op.create_index('uq_materials_ai_message_per_subject', 'materials', ['source_ai_message_id', 'subject_id'], unique=True, postgresql_where=sa.text('source_ai_message_id IS NOT NULL'))
    op.drop_constraint('ck_materials_kind', 'materials', type_='check')
    op.create_check_constraint('ck_materials_kind', 'materials', "kind IN ('note','link','pdf','image','mindmap','exercises')")
    op.drop_constraint('ck_materials_origin', 'materials', type_='check')
    op.create_check_constraint('ck_materials_origin', 'materials', "origin IN ('own','post','message','ai','recording')")


def downgrade() -> None:
    """Downgrade schema.

    Nao apaga dado de usuario em silencio: materiais de mapa mental ou exercicios viram nota e
    de origem `ai` ou `recording` viram proprios (a linha fica, so perde o tipo e a origem); a
    volta falha, com mensagem clara, se ainda houver gravacao com audio (o operador decide o que
    fazer com o arquivo). As demais tabelas da Fase 6 sao apagadas por inteiro.
    """
    bind = op.get_bind()
    audios = bind.execute(sa.text("SELECT count(*) FROM recordings WHERE audio_file_id IS NOT NULL")).scalar()
    if audios:
        raise RuntimeError(
            f"{audios} gravacao(oes) de aula com audio em `recordings`: apague ou exporte antes de "
            "voltar a migration (o downgrade nao apaga dados de usuario em silencio)."
        )

    op.drop_constraint('ck_materials_origin', 'materials', type_='check')
    op.execute("UPDATE materials SET origin = 'own' WHERE origin IN ('ai','recording')")
    op.create_check_constraint('ck_materials_origin', 'materials', "origin IN ('own','post','message')")
    op.drop_constraint('ck_materials_kind', 'materials', type_='check')
    op.execute("UPDATE materials SET kind = 'note' WHERE kind IN ('mindmap','exercises')")
    op.create_check_constraint('ck_materials_kind', 'materials', "kind IN ('note','link','pdf','image')")
    op.drop_index('uq_materials_ai_message_per_subject', table_name='materials')
    op.drop_constraint('fk_materials_source_ai_message', 'materials', type_='foreignkey')
    op.drop_column('materials', 'source_ai_message_id')
    op.drop_column('posts', 'ai_generated')
    op.drop_column('flashcards', 'ai_generated')
    op.drop_column('materials', 'ai_generated')

    op.drop_table('recording_saves')
    op.drop_table('recording_segments')
    op.drop_index('ix_recordings_user_created', table_name='recordings')
    op.drop_index('ix_recordings_usage', table_name='recordings')
    op.drop_index('uq_recordings_audio_file', table_name='recordings')
    op.drop_table('recordings')
    op.drop_index('ix_ai_generations_usage', table_name='ai_generations')
    op.drop_index('ix_ai_generations_user_created', table_name='ai_generations')
    op.drop_table('ai_generations')
    op.drop_table('ai_message_files')
    op.drop_index('ix_ai_messages_usage', table_name='ai_messages')
    op.drop_index('ix_ai_messages_user', table_name='ai_messages')
    op.drop_index('ix_ai_messages_conversation_created', table_name='ai_messages')
    op.drop_table('ai_messages')
    op.drop_index('ix_ai_conversations_user_updated', table_name='ai_conversations')
    op.drop_table('ai_conversations')
    op.drop_index('ix_ai_usage_ref', table_name='ai_usage')
    op.drop_index('ix_ai_usage_user_month', table_name='ai_usage')
    op.drop_index('ix_ai_usage_user_day', table_name='ai_usage')
    op.drop_table('ai_usage')
    op.drop_table('ai_preferences')
    op.drop_table('ai_consents')
    op.drop_index('ix_jobs_user_status', table_name='jobs')
    op.drop_index('ix_jobs_claim', table_name='jobs')
    op.drop_table('jobs')
