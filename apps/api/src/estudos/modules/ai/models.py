"""Esquema da Fase 6 (IA): consentimento, preferencias, Tutor, uso/cota, geracao e gravacao.

Tudo e privado ao dono (sempre filtrar por `user_id`) e some em cascata com o usuario.
"""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    REAL,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    PrimaryKeyConstraint,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin

USAGE_KINDS = "('chat','generation','recording','repair')"
USAGE_STATUSES = "('reserved','settled','failed','released')"
GENERATION_KINDS = "('summary','flashcards','mindmap','exercises','simulado','guide','exam_review')"
GENERATION_STATUSES = "('queued','running','ready','failed','saved','cancelled')"
RECORDING_STATUSES = "('created','queued','transcribing','summarizing','ready','failed')"
RETENTION_DAYS = "(7,30,90)"
# Falhas que se repetem com a mesma aula: tentar de novo daria no mesmo e cobraria outra vez.
PERMANENT_FAILURES = (
    "duration_mismatch",
    "duration_unknown",
    "no_speech",
    "audio_missing",
    "output_too_long",
)
SAVES_PK = "pk_recording_saves"


class AiConsent(Base):
    """Aceite dos termos de IA (uma linha por usuario). Revogar nao apaga conteudo."""

    __tablename__ = "ai_consents"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    terms_version: Mapped[str] = mapped_column(String(20))
    accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    use_history: Mapped[bool] = mapped_column(Boolean, server_default="false")


class AiPreference(Base):
    """Preferencias declaradas pelo usuario (o app nao infere estilo)."""

    __tablename__ = "ai_preferences"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    styles: Mapped[list] = mapped_column(JSONB, server_default="[]")
    education_level: Mapped[str | None] = mapped_column(String(12))
    notes: Mapped[str | None] = mapped_column(String(300))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class AiUsage(IdMixin, CreatedAtMixin, Base):
    """Uso de IA e reserva de cota. Fica quando o conteudo e apagado (so tokens, datas, modelo)."""

    __tablename__ = "ai_usage"
    __table_args__ = (
        CheckConstraint(f"kind IN {USAGE_KINDS}", name="ck_ai_usage_kind"),
        CheckConstraint(f"status IN {USAGE_STATUSES}", name="ck_ai_usage_status"),
        Index("ix_ai_usage_user_day", "user_id", "local_day"),
        Index("ix_ai_usage_user_month", "user_id", "local_month"),
        Index("ix_ai_usage_ref", "ref_id"),  # soltar o vinculo do que foi apagado
        # `failed` e `released` ficam fora: a chamada que falhou nao bloqueia a nova tentativa.
        Index(
            "uq_ai_usage_user_client",
            "user_id",
            "client_id",
            unique=True,
            postgresql_where=text("client_id IS NOT NULL AND status IN ('reserved','settled')"),
        ),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(10))
    status: Mapped[str] = mapped_column(String(8))
    model: Mapped[str | None] = mapped_column(String(60))
    tier: Mapped[str] = mapped_column(String(10))
    est_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    input_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    output_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    # Minutos de aula: o declarado na reserva e o real, somado pelos acertos (como nos tokens).
    est_minutes: Mapped[int] = mapped_column(Integer, server_default="0")
    minutes: Mapped[int] = mapped_column(Integer, server_default="0")
    # USD x 10^6; so preenchido quando AI_PRICES_JSON existe.
    cost_micros: Mapped[int | None] = mapped_column(BigInteger)
    ref_type: Mapped[str | None] = mapped_column(String(20))
    ref_id: Mapped[UUID | None] = mapped_column()
    # Chave de idempotencia do pedido que abriu a reserva; `quota.release` a apaga.
    client_id: Mapped[UUID | None] = mapped_column()
    # Dia e mes (primeiro dia) no fuso do usuario, gravados na escrita.
    local_day: Mapped[date] = mapped_column(Date)
    local_month: Mapped[date] = mapped_column(Date)
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AiConversation(IdMixin, CreatedAtMixin, Base):
    """Conversa do Tutor."""

    __tablename__ = "ai_conversations"
    __table_args__ = (Index("ix_ai_conversations_user_updated", "user_id", "updated_at"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID | None] = mapped_column(ForeignKey("subjects.id", ondelete="SET NULL"))
    question_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("questions.id", ondelete="SET NULL")
    )
    title: Mapped[str] = mapped_column(String(80))
    message_count: Mapped[int] = mapped_column(Integer, server_default="0")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class AiMessage(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "ai_messages"
    __table_args__ = (
        CheckConstraint("role IN ('user','assistant')", name="ck_ai_messages_role"),
        Index("ix_ai_messages_conversation_created", "conversation_id", "created_at"),
        # Cascata de usuario: as FKs para `users` e `ai_usage` procuram por estas colunas.
        Index("ix_ai_messages_user", "user_id"),
        Index("ix_ai_messages_usage", "usage_id"),
        Index(
            "uq_ai_messages_conversation_client",
            "conversation_id",
            "client_id",
            unique=True,
            postgresql_where=text("client_id IS NOT NULL"),
        ),
    )

    conversation_id: Mapped[UUID] = mapped_column(
        ForeignKey("ai_conversations.id", ondelete="CASCADE")
    )
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    role: Mapped[str] = mapped_column(String(9))
    content: Mapped[str] = mapped_column(Text)
    mode: Mapped[str | None] = mapped_column(String(10))
    hint_level: Mapped[int | None] = mapped_column(SmallInteger)
    usage_id: Mapped[UUID | None] = mapped_column(ForeignKey("ai_usage.id", ondelete="SET NULL"))
    model: Mapped[str | None] = mapped_column(String(60))
    # Chave de idempotencia do envio, so na pergunta (a resposta e a mensagem seguinte).
    client_id: Mapped[UUID | None] = mapped_column()


class AiMessageFile(Base):
    """Anexo de uma mensagem do Tutor (imagem ou PDF do proprio usuario)."""

    __tablename__ = "ai_message_files"
    __table_args__ = (UniqueConstraint("file_id", name="uq_ai_message_files_file"),)

    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("ai_messages.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    # Sem CASCADE e com checagem adiada, como em `message_attachments` (Fase 5): o arquivo nao
    # pode ser apagado enquanto a mensagem o usa, e na cascata de usuario o Postgres avalia a
    # remocao do arquivo antes de apagar as mensagens do mesmo usuario. Um arquivo, um uso.
    file_id: Mapped[UUID] = mapped_column(
        ForeignKey("files.id", deferrable=True, initially="DEFERRED")
    )


class AiGeneration(IdMixin, CreatedAtMixin, Base):
    """Rascunho de material gerado por IA (vive 30 dias; so editavel em `ready`)."""

    __tablename__ = "ai_generations"
    __table_args__ = (
        CheckConstraint(f"kind IN {GENERATION_KINDS}", name="ck_ai_generations_kind"),
        CheckConstraint(f"status IN {GENERATION_STATUSES}", name="ck_ai_generations_status"),
        Index("ix_ai_generations_user_created", "user_id", "created_at"),
        Index("ix_ai_generations_usage", "usage_id"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    topic_id: Mapped[UUID | None] = mapped_column(ForeignKey("topics.id", ondelete="SET NULL"))
    kind: Mapped[str] = mapped_column(String(12))
    params: Mapped[dict] = mapped_column(JSONB)
    source: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(9))
    result: Mapped[dict | None] = mapped_column(JSONB)
    error_code: Mapped[str | None] = mapped_column(String(40))
    usage_id: Mapped[UUID | None] = mapped_column(ForeignKey("ai_usage.id", ondelete="SET NULL"))
    saved_material_ids: Mapped[list] = mapped_column(JSONB, server_default="[]")
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Recording(IdMixin, CreatedAtMixin, Base):
    """Gravacao de aula: audio (so o dono le), transcricao em trechos e resumo."""

    __tablename__ = "recordings"
    __table_args__ = (
        CheckConstraint(f"status IN {RECORDING_STATUSES}", name="ck_recordings_status"),
        CheckConstraint(f"retention_days IN {RETENTION_DAYS}", name="ck_recordings_retention_days"),
        Index("ix_recordings_user_created", "user_id", "created_at"),
        # Um arquivo, um uso; tambem serve a `files.service.in_use`.
        Index("uq_recordings_audio_file", "audio_file_id", unique=True),
        Index("ix_recordings_usage", "usage_id"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(12))
    # Sem CASCADE e com checagem adiada: mesmo motivo de `AiMessageFile.file_id`.
    audio_file_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("files.id", deferrable=True, initially="DEFERRED")
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    notes: Mapped[list] = mapped_column(JSONB, server_default="[]")
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consent_version: Mapped[str] = mapped_column(String(20))
    retention_days: Mapped[int] = mapped_column(SmallInteger)
    delete_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_code: Mapped[str | None] = mapped_column(String(40))
    usage_id: Mapped[UUID | None] = mapped_column(ForeignKey("ai_usage.id", ondelete="SET NULL"))
    output: Mapped[dict | None] = mapped_column(JSONB)
    language: Mapped[str] = mapped_column(String(5))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    @property
    def retryable(self) -> bool:
        """Se `POST /recordings/{id}/retry` pode dar certo; o app esconde o botao se nao."""
        return self.status == "failed" and self.error_code not in PERMANENT_FAILURES


class RecordingSegment(Base):
    """Trecho transcrito. `low_confidence` marca o que o resumo trata com `[?]`."""

    __tablename__ = "recording_segments"

    recording_id: Mapped[UUID] = mapped_column(
        ForeignKey("recordings.id", ondelete="CASCADE"), primary_key=True
    )
    idx: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    start_ms: Mapped[int] = mapped_column(Integer)
    end_ms: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    confidence: Mapped[float | None] = mapped_column(REAL)
    low_confidence: Mapped[bool] = mapped_column(Boolean, server_default="false")


class RecordingSave(Base):
    """Registro de que a gravacao ja foi salva na materia: a chave garante uma vez so."""

    __tablename__ = "recording_saves"
    __table_args__ = (PrimaryKeyConstraint("recording_id", "subject_id", name=SAVES_PK),)

    recording_id: Mapped[UUID] = mapped_column(
        ForeignKey("recordings.id", ondelete="CASCADE", name="fk_recording_saves_recording")
    )
    subject_id: Mapped[UUID] = mapped_column(
        ForeignKey("subjects.id", ondelete="CASCADE", name="fk_recording_saves_subject")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
