"""Revisao espacada (Leitner simplificado). Funcoes puras, sem acesso a banco."""

from datetime import datetime, timedelta

# Dias ate a proxima revisao em cada estagio.
INTERVALS_DAYS: tuple[int, ...] = (1, 3, 7, 14)
LAST_STAGE = len(INTERVALS_DAYS) - 1


def next_review(
    stage: int | None, *, correct_without_hint: bool, now: datetime
) -> tuple[int, datetime]:
    """Calcula (novo_estagio, proximo_vencimento).

    Acerto sem dica sobe um estagio (ate o ultimo). Erro, ou acerto com dica,
    volta ao primeiro estagio. Primeira tentativa de um assunto cai no estagio 0.
    """
    if stage is None or not correct_without_hint:
        new_stage = 0
    else:
        new_stage = min(stage + 1, LAST_STAGE)
    return new_stage, now + timedelta(days=INTERVALS_DAYS[new_stage])
