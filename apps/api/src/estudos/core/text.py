"""Normalizacao de texto compartilhada pelas buscas."""

import unicodedata


def normalize_search(text: str) -> str:
    """Sem acentos, sem caixa e sem espacos nas pontas (busca tolerante a digitacao)."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()
