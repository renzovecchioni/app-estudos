"""Texto do usuario: validacao comum e normalizacao compartilhada pelas buscas."""

import unicodedata
from typing import Annotated

from pydantic import AfterValidator


def no_nul(value: str) -> str:
    """O Postgres recusa NUL em texto: vira 422 aqui em vez de 500 la."""
    if "\x00" in value:
        raise ValueError("texto com caractere invalido")
    return value


# Texto do usuario e sempre texto puro: nada de HTML/Markdown e nenhum tratamento alem disto.
PlainText = Annotated[str, AfterValidator(no_nul)]


def normalize_search(text: str) -> str:
    """Sem acentos, sem caixa e sem espacos nas pontas (busca tolerante a digitacao)."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()
