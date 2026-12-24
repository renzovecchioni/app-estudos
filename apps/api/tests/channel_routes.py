"""Lista UNICA das rotas que recebem um canal pelo id.

`tests/test_channels.py::test_every_channel_route_returns_404_when_not_readable` le esta lista, e
`test_channel_route_matrix_is_complete` falha se uma rota com `{channel_id}` ficar de fora: toda
rota nova entra AQUI, na task que a cria.

Cada item: (metodo, caminho com `{channel_id}` e/ou `{user_id}` de um membro do canal, corpo JSON
minimo e valido).
"""

from typing import Any

ChannelRoute = tuple[str, str, dict[str, Any] | None]

CHANNEL_ROUTES: list[ChannelRoute] = [
    ("PATCH", "/channels/{channel_id}", {"name": "Outro nome"}),
    ("DELETE", "/channels/{channel_id}", None),
    ("GET", "/channels/{channel_id}/members", None),
    ("PUT", "/channels/{channel_id}/members/{user_id}", None),
    ("DELETE", "/channels/{channel_id}/members/{user_id}", None),
    ("GET", "/channels/{channel_id}/messages", None),
    ("POST", "/channels/{channel_id}/messages", {"body": "oi"}),
]
