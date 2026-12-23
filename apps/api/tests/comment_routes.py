"""Lista UNICA das rotas que recebem um comentario pelo id (`{comment_id}`).

`tests/test_comments.py::test_every_comment_route_returns_404_when_not_visible` le esta lista:
toda rota nova com `{comment_id}` (denunciar comentario...) entra AQUI, na task que a cria.
As rotas com `{post_id}` (listar e criar comentarios) ficam em `tests/post_routes.py`.

Cada item: (metodo, caminho com `{comment_id}`, corpo JSON minimo).
"""

from typing import Any

CommentRoute = tuple[str, str, dict[str, Any] | None]

COMMENT_ROUTES: list[CommentRoute] = [
    ("DELETE", "/comments/{comment_id}", None),
    ("PUT", "/comments/{comment_id}/mark", {"mark": "helpful"}),
]


def route_id(route: CommentRoute) -> str:
    method, path, _ = route
    return f"{method} {path}"
