from collections.abc import AsyncIterator
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, event, func
from sqlalchemy.engine import ExceptionContext
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from estudos.core.config import get_settings

# `hide_parameters`: a mensagem de erro do SQLAlchemy nao repete os valores (texto do usuario).
engine = create_async_engine(get_settings().database_url, pool_pre_ping=True, hide_parameters=True)


@event.listens_for(engine.sync_engine, "handle_error")
def _hide_driver_values(context: ExceptionContext) -> None:
    """Completa o `hide_parameters`: o asyncpg cita o valor recusado na propria mensagem e o
    Postgres o repete no DETAIL (`Key (email)=(...)`), e os dois iriam para o log no traceback.

    Ficam a classe, o SQLSTATE, o nome da constraint e o SQL (que so tem `$1`, `$2`...). Erro de
    conexao nao tem comando nem texto de usuario e passa inteiro.
    """
    if context.statement is None:
        return
    exc: BaseException | None = context.original_exception
    code = getattr(exc, "sqlstate", None)
    message = f"erro do banco (sqlstate {code}); valores ocultados"
    constraint = getattr(exc.__cause__, "constraint_name", None)
    if constraint:
        message += f"; constraint {constraint}"
    if context.sqlalchemy_exception is not None:
        context.sqlalchemy_exception.args = (f"({type(exc).__name__}) {message}",)
    while exc is not None:
        # `UnicodeError` guarda o texto fora de `args`, e a mensagem dele so cita o caractere.
        if not isinstance(exc, UnicodeError):
            exc.args = (message,)
        if getattr(exc, "detail", None):
            exc.detail = None
        exc = exc.__cause__


SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class IdMixin:
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)


class CreatedAtMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
