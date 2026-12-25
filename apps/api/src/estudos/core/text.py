"""Texto do usuario: validacao comum e normalizacao compartilhada pelas buscas."""

import re
import unicodedata
from typing import Annotated

from pydantic import AfterValidator

_UNSTORABLE = re.compile(r"[\x00\ud800-\udfff]")


def no_nul(value: str) -> str:
    """O Postgres recusa NUL e surrogate solto em texto: vira 422 aqui em vez de 500 la.

    Surrogate solto aparece quando o cliente corta o texto no meio de um emoji. O emoji inteiro
    chega como um caractere so e passa.
    """
    if _UNSTORABLE.search(value):
        raise ValueError("texto com caractere invalido")
    return value


def strip_unstorable(value: str) -> str:
    """Para texto que nao veio do usuario (transcricao): remove o que `no_nul` recusaria."""
    return _UNSTORABLE.sub("", value)


def no_control_chars(value: str) -> str:
    """Texto puro, gravado sem nenhuma mudanca; caractere de controle (fora \\n e \\t) e 422.

    Recusar (em vez de limpar) mantem a regra "gravado exatamente como enviado" e impede que
    sequencias de escape cheguem ao terminal do operador.
    """
    for ch in value:
        if ch not in "\n\t" and unicodedata.category(ch) == "Cc":
            raise ValueError("texto com caractere de controle")
    return value


# Texto do usuario e sempre texto puro: nada de HTML/Markdown e nenhum tratamento alem disto.
PlainText = Annotated[str, AfterValidator(no_nul)]


def normalize_search(text: str) -> str:
    """Sem acentos, sem caixa e sem espacos nas pontas (busca tolerante a digitacao)."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()


def fold_search(text: str) -> str:
    """Como `normalize_search`, com os espacos repetidos reduzidos a um."""
    return " ".join(normalize_search(text).split())


LIKE_ESCAPE = "\\"


def escape_like(term: str) -> str:
    """`%`, `_` e `\\` do termo valem como texto no LIKE (use com `escape=LIKE_ESCAPE`)."""
    for special in (LIKE_ESCAPE, "%", "_"):
        term = term.replace(special, LIKE_ESCAPE + special)
    return term
