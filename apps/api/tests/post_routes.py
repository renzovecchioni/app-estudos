"""Lista UNICA das rotas que recebem um post (direta ou indiretamente, como o anexo).

`tests/test_visibility_parity.py::test_every_post_route_returns_404_when_not_visible` le esta
lista: toda rota nova que recebe `post_id` (apoio, salvar, responder, salvar na materia,
comentarios, denunciar...) entra AQUI, na task que a cria.

Cada item: (metodo, caminho com `{post_id}` e/ou `{file_id}` do 1o anexo, corpo JSON minimo).
"""

from typing import Any

PostRoute = tuple[str, str, dict[str, Any] | None]

POST_ROUTES: list[PostRoute] = [
    ("GET", "/posts/{post_id}", None),
    ("GET", "/files/{file_id}/link", None),
    # Apagar e so do autor; para os outros o post nao existe.
    ("DELETE", "/posts/{post_id}", None),
]


def route_id(route: PostRoute) -> str:
    method, path, _ = route
    return f"{method} {path}"
