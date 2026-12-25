"""Registro dos handlers de trabalho e das tarefas de manutencao da IA.

Os handlers de trabalho (`@register("<tipo>")` de `estudos.core.jobs`) entram aqui nas tarefas que
os criam (geracao, transcricao, resumo). Este modulo e importado pelo worker, entao importa-lo e o
que registra tudo.
"""

import logging
from collections.abc import Awaitable, Callable
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.storage import Storage

logger = logging.getLogger(__name__)

MaintenanceFn = Callable[[AsyncSession, Storage, datetime], Awaitable[None]]
_MAINTENANCE: list[MaintenanceFn] = []


def register_maintenance(fn: MaintenanceFn) -> MaintenanceFn:
    """Registra uma tarefa periodica (o worker chama a cada 5 minutos)."""
    _MAINTENANCE.append(fn)
    return fn


async def run_maintenance(session: AsyncSession, storage: Storage, now: datetime) -> None:
    """Roda cada tarefa registrada, confirmando ao fim de cada uma.

    Uma tarefa que falha e desfeita (rollback) e so a classe do erro vai para o log; as demais
    continuam, e o worker nunca cai por causa de manutencao.
    """
    for fn in list(_MAINTENANCE):
        try:
            await fn(session, storage, now)
            await session.commit()
        except Exception as exc:
            await session.rollback()
            logger.error("manutencao %s falhou: %s", fn.__name__, type(exc).__name__)
