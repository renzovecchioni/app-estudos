"""Divisao dos minutos diarios entre revisao, questoes novas e correcao."""

MINUTES_PER_ITEM = 2
BUCKETS = ("review", "new", "correction")
# Proporcao padrao 25/50/25 (revisao / novas / correcao), em partes de 4.
_WEIGHTS = {"review": 1, "new": 2, "correction": 1}
# Ordem em que minutos sobrando sao entregues.
_PRIORITY = ("new", "review", "correction")


def allocate_minutes(total: int, demand: dict[str, int] | None = None) -> dict[str, int]:
    """Divide `total` minutos entre os baldes.

    Sem `demand`: divisao fixa 25/50/25 (resto vai para questoes novas).
    Com `demand` (numero de itens disponiveis por balde): limita cada balde a
    itens * MINUTES_PER_ITEM e redistribui o que sobrou para quem ainda tem
    itens. Se nao houver itens suficientes, minutos ficam sem uso (nao inventa tarefa).
    """
    if total < 0:
        raise ValueError("total de minutos nao pode ser negativo")

    parts = sum(_WEIGHTS.values())
    alloc = {b: total * _WEIGHTS[b] // parts for b in BUCKETS}
    alloc["new"] += total - sum(alloc.values())

    if demand is None:
        return alloc

    caps = {b: max(demand.get(b, 0), 0) * MINUTES_PER_ITEM for b in BUCKETS}
    alloc = {b: min(alloc[b], caps[b]) for b in BUCKETS}
    leftover = total - sum(alloc.values())
    for bucket in _PRIORITY:
        if leftover <= 0:
            break
        give = min(leftover, caps[bucket] - alloc[bucket])
        alloc[bucket] += give
        leftover -= give
    return alloc
