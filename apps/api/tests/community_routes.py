"""Lista UNICA das rotas que recebem uma comunidade (pelo id ou pela imagem dela).

`tests/test_communities.py::test_every_community_route_returns_404_when_not_visible` le esta
lista, e `test_route_matrix_is_complete` falha se uma rota com `{community_id}` ficar de fora:
toda rota nova entra AQUI, na task que a cria.

Cada item: (metodo, caminho com `{community_id}` e/ou `{file_id}` da imagem, corpo JSON minimo
e valido; os textos do corpo sao preenchidos como o caminho).
"""

from typing import Any

CommunityRoute = tuple[str, str, dict[str, Any] | None]

COMMUNITY_ROUTES: list[CommunityRoute] = [
    ("GET", "/communities/{community_id}", None),
    ("PATCH", "/communities/{community_id}", {"name": "Outro nome"}),
    ("DELETE", "/communities/{community_id}", None),
    ("GET", "/files/{file_id}/link", None),
]


def route_id(route: CommunityRoute) -> str:
    method, path, _ = route
    return f"{method} {path}"
