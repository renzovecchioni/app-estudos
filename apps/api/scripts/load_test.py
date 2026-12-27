"""Teste de carga do WebSocket e do feed contra um uvicorn proprio.

Uso (em apps/api, depois de `load_seed.py`):
    DATABASE_URL=.../estudos_load RATE_LIMIT_ENABLED=false \\
        .venv/bin/uvicorn estudos.main:app --port 8001 --ws-max-size 4096
    .venv/bin/python scripts/load_test.py ws --clients 200
    .venv/bin/python scripts/load_test.py feed --concurrency 50 --seconds 60

Os tokens sao assinados aqui com o `JWT_SECRET` do `.env` para os usuarios do `load_seed.py`: um
servidor apontado para outro banco responde 401. Recusa `LOAD_DATABASE_URL` sem `_load` no fim.

`ws` mede do POST da mensagem ate o quadro `event` chegar a cada cliente (uma mensagem de cada
vez); com `--reread`, cada cliente rele a primeira pagina ao receber, como o app, e o tempo ate a
lista chegar tambem e medido. `feed` repete `GET /feed` sem pausa entre os pedidos.
"""

import argparse
import asyncio
import json
import math
import random
import sys
import time
from collections import Counter

import httpx
import websockets
from load_common import USERS, load_database_url, uid

CHANNEL = uid("channel", 0)
EVENT_TIMEOUT = 15


def percentile(values: list[float], p: float) -> float:
    """Posto mais proximo (nearest rank)."""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(p / 100 * len(ordered)) - 1)]


def summary(name: str, seconds: list[float]) -> str:
    if not seconds:
        return f"{name}: sem amostras"
    ms = [s * 1000 for s in seconds]
    return (
        f"{name}: n={len(ms)} p50={percentile(ms, 50):.0f} ms p95={percentile(ms, 95):.0f} ms"
        f" max={max(ms):.0f} ms"
    )


def headers(user: int) -> dict[str, str]:
    from estudos.core.security import create_access_token

    return {"Authorization": f"Bearer {create_access_token(uid('user', user))}"}


class Run:
    def __init__(self) -> None:
        self.errors: Counter[str] = Counter()
        self.close_codes: Counter[int] = Counter()
        self.delivery: list[float] = []
        self.reread: list[float] = []


async def ws_test(args: argparse.Namespace) -> Run:
    run = Run()
    ws_url = args.url.replace("http", "ws", 1) + "/ws"
    # Abaixo dos 5 s em que o uvicorn fecha conexao ociosa: reusar uma ja fechada da `ReadError`.
    limits = httpx.Limits(max_connections=args.clients + 10, keepalive_expiry=2)
    async with httpx.AsyncClient(base_url=args.url, timeout=30, limits=limits) as http:
        sockets: list[websockets.ClientConnection] = []
        arrived: asyncio.Queue[None] = asyncio.Queue()
        sent_at = 0.0

        async def connect(user: int) -> None:
            try:
                ws = await websockets.connect(ws_url, open_timeout=30)
                token = headers(user)["Authorization"].removeprefix("Bearer ")
                await ws.send(json.dumps({"type": "auth", "token": token}))
                await ws.send(json.dumps({"type": "subscribe", "channel_id": str(CHANNEL)}))
                frame = json.loads(await asyncio.wait_for(ws.recv(), 30))
                if frame["type"] != "subscribed":
                    raise RuntimeError(f"assinatura recusada: {frame}")
                sockets.append(ws)
            except Exception as exc:
                run.errors[f"conexao: {type(exc).__name__}: {exc}"[:120]] += 1

        async def reread(user: int) -> None:
            try:
                r = await http.get(f"/channels/{CHANNEL}/messages", headers=headers(user))
                if r.status_code == 200:
                    run.reread.append(time.perf_counter() - sent_at)
                else:
                    run.errors[f"releitura: HTTP {r.status_code}"] += 1
            except httpx.HTTPError as exc:
                run.errors[f"releitura: {type(exc).__name__}"] += 1

        async def listen(user: int, ws: websockets.ClientConnection) -> None:
            rereads = []
            try:
                async for raw in ws:
                    frame = json.loads(raw)
                    if frame["type"] != "event":
                        run.errors[f"quadro inesperado: {frame['type']}"] += 1
                        continue
                    run.delivery.append(time.perf_counter() - sent_at)
                    if args.reread:
                        rereads.append(asyncio.create_task(reread(user)))
                        rereads[-1].add_done_callback(lambda _: arrived.put_nowait(None))
                    else:
                        arrived.put_nowait(None)
            except websockets.ConnectionClosed:
                pass
            if ws.close_code is not None and ws.close_code != 1000:
                run.close_codes[ws.close_code] += 1

        started = time.perf_counter()
        for start in range(0, args.clients, 20):  # em levas: o alvo e a entrega, nao a subida
            await asyncio.gather(*(connect(u) for u in range(start, min(start + 20, args.clients))))
        print(f"{len(sockets)}/{args.clients} assinantes em {time.perf_counter() - started:.1f} s")
        # `sockets` esta na ordem de chegada; cada cliente e de um usuario diferente.
        listeners = [asyncio.create_task(listen(u, ws)) for u, ws in enumerate(sockets)]

        posts: list[float] = []
        for i in range(args.messages):
            sender = headers((args.clients + i) % USERS)
            while not arrived.empty():
                arrived.get_nowait()
            sent_at = time.perf_counter()
            r = await http.post(
                f"/channels/{CHANNEL}/messages", headers=sender, json={"body": f"carga {i}"}
            )
            posts.append(time.perf_counter() - sent_at)
            if not r.is_success:
                run.errors[f"envio: HTTP {r.status_code}"] += 1
                continue
            try:
                async with asyncio.timeout(EVENT_TIMEOUT):
                    for _ in range(sum(not t.done() for t in listeners)):
                        await arrived.get()
            except TimeoutError:
                run.errors["entrega: nem todos receberam em 15 s"] += 1
            await asyncio.sleep(args.interval)

        for ws in sockets:
            await ws.close()
        await asyncio.gather(*listeners)

    print(summary("POST da mensagem", posts))
    print(summary("entrega do evento", run.delivery))
    if args.reread:
        print(summary("entrega + releitura", run.reread))
    expected = args.clients * args.messages
    print(f"eventos recebidos: {len(run.delivery)}/{expected}")
    return run


async def feed_test(args: argparse.Namespace) -> Run:
    run = Run()
    latencies: dict[str, list[float]] = {"for_you": [], "following": []}
    limits = httpx.Limits(max_connections=args.concurrency, keepalive_expiry=2)
    async with httpx.AsyncClient(base_url=args.url, timeout=30, limits=limits) as http:
        deadline = time.perf_counter() + args.seconds

        async def reader(worker: int) -> None:
            rng = random.Random(worker)
            auth = headers(worker)
            cursor = None
            while time.perf_counter() < deadline:
                tab = rng.choice(("for_you", "following"))
                params: dict[str, str | int] = {"tab": tab}
                if tab == "for_you":
                    params["page"] = rng.choice((0, 0, 0, 1, 2))
                elif cursor and rng.random() < 0.3:
                    params["cursor"] = cursor
                start = time.perf_counter()
                try:
                    r = await http.get("/feed", params=params, headers=auth)
                except httpx.HTTPError as exc:
                    run.errors[type(exc).__name__] += 1
                    continue
                elapsed = time.perf_counter() - start
                if r.status_code != 200 or not r.json()["items"]:
                    run.errors[f"HTTP {r.status_code}" + (" vazio" if r.is_success else "")] += 1
                    continue
                latencies[tab].append(elapsed)
                if tab == "following":
                    cursor = r.json()["next_cursor"]
                await asyncio.sleep(args.think)

        await asyncio.gather(*(reader(w) for w in range(args.concurrency)))

    total = latencies["for_you"] + latencies["following"]
    print(summary("GET /feed", total))
    for tab, values in latencies.items():
        print(summary(f"  {tab}", values))
    print(f"{len(total) / args.seconds:.1f} pedidos/s")
    return run


def main() -> int:
    load_database_url()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://127.0.0.1:8001")
    sub = parser.add_subparsers(dest="mode", required=True)
    ws = sub.add_parser("ws")
    ws.add_argument("--clients", type=int, default=200, choices=range(1, USERS + 1), metavar="N")
    ws.add_argument("--messages", type=int, default=30)
    ws.add_argument("--interval", type=float, default=0.5)
    ws.add_argument("--reread", action="store_true")
    feed = sub.add_parser("feed")
    feed.add_argument("--concurrency", type=int, default=50)
    feed.add_argument("--seconds", type=float, default=60)
    feed.add_argument("--think", type=float, default=0.0, help="pausa entre pedidos, em segundos")
    args = parser.parse_args()

    run = asyncio.run(ws_test(args) if args.mode == "ws" else feed_test(args))
    print(f"erros: {dict(run.errors) or 0}")
    print(f"codigos de fechamento: {dict(run.close_codes) or 'nenhum fora do 1000'}")
    return 1 if run.errors or run.close_codes else 0


if __name__ == "__main__":
    sys.exit(main())
