"""Tempo real: do `NOTIFY` do Postgres as conexoes WebSocket DESTE processo (Fase 5).

Quem escreve emite `pg_notify` na propria transacao (`communities/events.py`), entao o aviso so
existe depois do commit. Cada processo tem um `Hub` com uma conexao dedicada em `LISTEN` e
entrega aos seus proprios assinantes. Avisos e quadros levam so ids, nunca conteudo.

O acesso e conferido de novo a CADA entrega (`Hub.readers`): perder a leitura do canal, por
qualquer motivo, vira `revoked` no lugar do evento. Custo: uma consulta por evento e por processo
com assinantes do canal, seja qual for a audiencia; rajadas do mesmo canal viram uma so.

O hub nao trava linha nenhuma. Limites por processo: com varias instancias, o teto de conexoes
por usuario multiplica. O `LISTEN` exige conexao direta ao Postgres (nao funciona atras de
PgBouncer em modo transacao).
"""

import asyncio
import json
import logging
from collections import deque
from collections.abc import Awaitable, Callable, Iterable
from uuid import UUID

import asyncpg

logger = logging.getLogger(__name__)

NOTIFY_CHANNEL = "estudos_events"
LISTENER_NAME = "estudos-tempo-real"  # `application_name` da conexao de LISTEN

MAX_CONNECTIONS_PER_USER = 5
MAX_QUEUE = 64  # quadros esperando um cliente; os eventos ja sao no maximo um por canal

CLOSE_GOING_AWAY = 1001
CLOSE_INTERNAL = 1011
CLOSE_TRY_AGAIN = 1013  # cliente lento demais

RETRY_FIRST = 0.5
RETRY_MAX = 30
CONNECT_TIMEOUT = 10
HEARTBEAT = 30  # um `SELECT 1` acusa a conexao que morreu sem avisar
READERS_TIMEOUT = 10
STOP_TIMEOUT = 5

# (canal, usuarios) -> quais deles leem o canal AGORA
Readers = Callable[[UUID, set[UUID]], Awaitable[set[UUID]]]
Notice = tuple[str, UUID, UUID | None]  # (tipo, canal, usuario)


async def _nobody(channel_id: UUID, user_ids: set[UUID]) -> set[UUID]:
    return set()


def dsn_from(database_url: str) -> str:
    """A URL do SQLAlchemy no formato do asyncpg (que chama `ssl` de `sslmode`)."""
    dsn = database_url.replace("postgresql+asyncpg://", "postgresql://", 1)
    return dsn.replace("?ssl=", "?sslmode=").replace("&ssl=", "&sslmode=")


def _parse(payload: object) -> Notice | None:
    if not isinstance(payload, dict):
        return None
    kind, channel, user = payload.get("k"), payload.get("ch"), payload.get("u")
    try:
        if kind == "event":
            return kind, UUID(channel), None
        if kind == "revoke":
            return kind, UUID(channel), UUID(user)
    except (ValueError, TypeError, AttributeError):
        pass
    return None


class Connection:
    """Um cliente do ponto de vista do hub: quem e, o que assina e a fila do que falta enviar.

    Nada aqui espera pela rede, entao um cliente lento nao atrasa os outros. `closed` recebe o
    codigo de fechamento; o primeiro vale.
    """

    def __init__(self) -> None:
        self.user_id: UUID | None = None
        self.channels: set[UUID] = set()
        self.closed: asyncio.Future[int] = asyncio.get_running_loop().create_future()
        self.finished = asyncio.Event()  # saiu do hub
        self._queue: deque[dict] = deque()
        self._wake = asyncio.Event()
        self._timer: asyncio.TimerHandle | None = None

    def close(self, code: int) -> None:
        if not self.closed.done():
            self.closed.set_result(code)

    def close_in(self, seconds: float, code: int) -> None:
        """Marca o fechamento. Um novo prazo substitui o anterior."""
        self.cancel_timer()
        self._timer = asyncio.get_running_loop().call_later(max(0, seconds), self.close, code)

    def cancel_timer(self) -> None:
        if self._timer is not None:
            self._timer.cancel()

    def push(self, frame: dict) -> None:
        if self.closed.done():
            return
        if len(self._queue) >= MAX_QUEUE:
            self.close(CLOSE_TRY_AGAIN)
            return
        self._queue.append(frame)
        self._wake.set()

    def push_event(self, channel_id: UUID) -> None:
        """No maximo um evento pendente por canal: o app rele a lista inteira de qualquer modo."""
        frame = {"type": "event", "channel_id": str(channel_id)}
        if frame not in self._queue:
            self.push(frame)

    def push_revoked(self, channel_id: UUID) -> None:
        self.forget_event(channel_id)
        self.push({"type": "revoked", "channel_id": str(channel_id)})

    def forget_event(self, channel_id: UUID) -> None:
        frame = {"type": "event", "channel_id": str(channel_id)}
        if frame in self._queue:
            self._queue.remove(frame)

    async def next_frame(self) -> dict:
        while not self._queue:
            self._wake.clear()
            await self._wake.wait()
        return self._queue.popleft()


class Hub:
    def __init__(
        self,
        readers: Readers = _nobody,  # sem conferencia configurada, ninguem recebe nada
        connect: Callable[..., Awaitable[asyncpg.Connection]] = asyncpg.connect,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.readers = readers
        self.connections: set[Connection] = set()
        self.listening = asyncio.Event()
        self.listener_pid: int | None = None  # backend do Postgres que faz o LISTEN
        self._connect = connect
        self._sleep = sleep
        self._delay = RETRY_FIRST
        self._by_channel: dict[UUID, set[Connection]] = {}
        self._by_user: dict[UUID, set[Connection]] = {}
        self._tasks: list[asyncio.Task] = []
        # Avisos ainda nao tratados, na ordem de chegada e sem repeticao.
        self._pending: dict[Notice, None] = {}
        self._has_work = asyncio.Event()

    # --- ciclo de vida ---

    async def start(self, dsn: str) -> None:
        """Sobe o ouvinte e o despachante. Nao espera o banco: a API sobe sem tempo real e o
        ouvinte segue tentando (`listening` diz se esta de pe)."""
        if self._tasks:
            raise RuntimeError("O hub ja esta rodando")
        # Novos a cada subida: um `Event` pertence ao laco em que foi esperado.
        self.listening, self._has_work = asyncio.Event(), asyncio.Event()
        self._tasks = [
            asyncio.create_task(self._listen(dsn), name="realtime-listen"),
            asyncio.create_task(self._work(), name="realtime-dispatch"),
        ]

    async def stop(self) -> None:
        """Encerra as tarefas, fecha as conexoes com 1001 e espera que elas saiam."""
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []
        self._pending.clear()
        open_now = list(self.connections)
        for conn in open_now:
            conn.close(CLOSE_GOING_AWAY)
        try:
            async with asyncio.timeout(STOP_TIMEOUT):
                for conn in open_now:
                    await conn.finished.wait()
        except TimeoutError:
            logger.warning("Tempo real: %d conexoes nao fecharam a tempo", len(self.connections))

    # --- conexoes e assinaturas ---

    def register(self, conn: Connection) -> None:
        """Toda conexao aberta, mesmo antes de se autenticar, para que `stop` a feche."""
        self.connections.add(conn)

    def admit(self, conn: Connection, user_id: UUID) -> bool:
        """Associa a conexao ao usuario; False se ele ja tem o maximo de conexoes aqui."""
        mine = self._by_user.setdefault(user_id, set())
        if len(mine) >= MAX_CONNECTIONS_PER_USER:
            return False
        mine.add(conn)
        conn.user_id = user_id
        return True

    def unregister(self, conn: Connection) -> None:
        for channel_id in list(conn.channels):
            self.unsubscribe(conn, channel_id)
        if conn.user_id is not None and (mine := self._by_user.get(conn.user_id)):
            mine.discard(conn)
            if not mine:
                del self._by_user[conn.user_id]
        self.connections.discard(conn)
        conn.finished.set()

    def subscribe(self, conn: Connection, channel_id: UUID) -> None:
        """Quem chama ja conferiu que o usuario le o canal. Sem efeito em conexao que ja saiu."""
        if conn in self.connections:
            conn.channels.add(channel_id)
            self._by_channel.setdefault(channel_id, set()).add(conn)

    def unsubscribe(self, conn: Connection, channel_id: UUID) -> None:
        conn.channels.discard(channel_id)
        conn.forget_event(channel_id)
        if (subscribed := self._by_channel.get(channel_id)) is not None:
            subscribed.discard(conn)
            if not subscribed:
                del self._by_channel[channel_id]

    def subscribers(self, channel_id: UUID) -> list[Connection]:
        return list(self._by_channel.get(channel_id, ()))

    def _revoke(self, conns: Iterable[Connection], channel_id: UUID) -> None:
        for conn in conns:
            self.unsubscribe(conn, channel_id)
            conn.push_revoked(channel_id)

    def drop_user_channel(self, user_id: UUID, channel_id: UUID) -> None:
        """Encerra a assinatura em todas as conexoes do usuario neste processo e avisa."""
        self._revoke([c for c in self.subscribers(channel_id) if c.user_id == user_id], channel_id)

    # --- entrega ---

    async def dispatch(self, payload: dict) -> None:
        """Trata um aviso: `{"k": "event"|"revoke", "ch": canal, "u": usuario?}`."""
        notice = _parse(payload)
        if notice is None:
            logger.warning("Tempo real: aviso desconhecido ignorado")
            return
        await self._deliver(notice)

    async def _deliver(self, notice: Notice) -> None:
        kind, channel_id, user_id = notice
        if kind == "revoke":
            self.drop_user_channel(user_id, channel_id)
            return
        conns = self.subscribers(channel_id)
        if not conns:
            return
        try:
            async with asyncio.timeout(READERS_TIMEOUT):
                allowed = await self.readers(channel_id, {c.user_id for c in conns})
        except Exception:
            # Sem poder conferir, nada e entregue. Fechar faz o app reconectar e reler.
            logger.exception("Tempo real: falha ao conferir o acesso ao canal")
            for conn in conns:
                conn.close(CLOSE_INTERNAL)
            return
        # Quem cancelou a assinatura durante a consulta nao recebe mais nada.
        conns = [c for c in conns if channel_id in c.channels]
        self._revoke([c for c in conns if c.user_id not in allowed], channel_id)
        for conn in conns:
            if conn.user_id in allowed:
                conn.push_event(channel_id)

    def _enqueue(self, notice: Notice) -> None:
        if notice[1] in self._by_channel:
            self._pending[notice] = None
            self._has_work.set()

    async def _work(self) -> None:
        """Um aviso por vez, na ordem dos commits. Os iguais que se acumulam viram um."""
        while True:
            while not self._pending:
                self._has_work.clear()
                await self._has_work.wait()
            notice = next(iter(self._pending))
            # Antes de conferir: um aviso igual que chegue durante a consulta vale de novo.
            del self._pending[notice]
            try:
                await self._deliver(notice)
            except Exception:
                logger.exception("Tempo real: falha ao entregar um aviso")

    # --- ouvinte ---

    def on_notify(self, _conn: object, _pid: int, _channel: str, raw: str) -> None:
        try:
            notice = _parse(json.loads(raw))
        except (ValueError, RecursionError):
            notice = None
        if notice is None:
            logger.warning("Tempo real: NOTIFY desconhecido ignorado")
        else:
            self._enqueue(notice)

    async def _listen(self, dsn: str) -> None:
        """Mantem o ouvinte de pe, com espera crescente entre as tentativas seguidas."""
        self._delay = RETRY_FIRST
        while True:
            try:
                await self._listen_once(dsn)
            except Exception as exc:
                logger.warning("Tempo real: ouvinte fora do ar (%s: %s)", type(exc).__name__, exc)
            await self._sleep(self._delay)
            self._delay = min(self._delay * 2, RETRY_MAX)

    async def _listen_once(self, dsn: str) -> None:
        """Uma conexao de LISTEN, do comeco ao fim: so termina com excecao."""
        conn = await self._connect(
            dsn, timeout=CONNECT_TIMEOUT, server_settings={"application_name": LISTENER_NAME}
        )
        try:
            lost = asyncio.Event()
            conn.add_termination_listener(lambda *_: lost.set())
            await conn.add_listener(NOTIFY_CHANNEL, self.on_notify)
            self.listener_pid = conn.get_server_pid()
            self.listening.set()
            self._delay = RETRY_FIRST
            # Nao ha como saber o que se perdeu sem ouvinte: cada canal assinado ganha um evento.
            for channel_id in list(self._by_channel):
                self._enqueue(("event", channel_id, None))
            while not lost.is_set():
                try:
                    async with asyncio.timeout(HEARTBEAT):
                        await lost.wait()
                except TimeoutError:
                    await conn.execute("SELECT 1", timeout=CONNECT_TIMEOUT)
            raise ConnectionError("conexao encerrada")
        finally:
            self.listening.clear()
            self.listener_pid = None
            conn.terminate()


hub = Hub()
