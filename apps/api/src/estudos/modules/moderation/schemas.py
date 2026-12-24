"""Corpo da denuncia. Valores fechados, iguais aos CHECKs da tabela `reports`."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from estudos.core.text import no_control_chars

TargetType = Literal["post", "comment", "user", "message"]
Reason = Literal["spam", "abuso", "inadequado", "menor", "outro"]
# Resolucao do operador: `dismissed` (dispensada) ou `actioned` (o conteudo foi ocultado).
Resolution = Literal["dismissed", "actioned"]
MAX_DETAILS = 500  # = tamanho da coluna `reports.details`


class ReportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_type: TargetType
    target_id: UUID
    reason: Reason
    details: (
        Annotated[str, StringConstraints(max_length=MAX_DETAILS), AfterValidator(no_control_chars)]
        | None
    ) = None


class ReportReceived(BaseModel):
    status: Literal["received"] = "received"
