"""Corpo da denuncia. Valores fechados, iguais aos CHECKs da tabela `reports`."""

import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

TargetType = Literal["post", "comment", "user"]
Reason = Literal["spam", "abuso", "inadequado", "menor", "outro"]
# Resolucao do operador: `dismissed` (dispensada) ou `actioned` (o conteudo foi ocultado).
Resolution = Literal["dismissed", "actioned"]
MAX_DETAILS = 500  # = tamanho da coluna `reports.details`


def _no_control_chars(value: str) -> str:
    """Texto puro, gravado sem nenhuma mudanca; caractere de controle (fora \\n e \\t) e 422.

    Recusar (em vez de limpar) mantem a regra "gravado exatamente como enviado" e impede que
    sequencias de escape cheguem ao terminal do operador.
    """
    for ch in value:
        if ch not in "\n\t" and unicodedata.category(ch) == "Cc":
            raise ValueError("texto com caractere de controle")
    return value


class ReportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_type: TargetType
    target_id: UUID
    reason: Reason
    details: (
        Annotated[str, StringConstraints(max_length=MAX_DETAILS), AfterValidator(_no_control_chars)]
        | None
    ) = None


class ReportReceived(BaseModel):
    status: Literal["received"] = "received"
