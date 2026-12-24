"""Lista UNICA das rotas que recebem uma mensagem (pelo id ou pelo anexo dela).

`tests/test_messages.py::test_every_message_route_returns_404_when_not_readable` le esta lista, e
`test_message_route_matrix_is_complete` falha se uma rota com `{message_id}` ficar de fora: toda
rota nova entra AQUI, na task que a cria. `community_routes.py` tambem a inclui.

Cada item: (metodo, caminho com `{message_id}` ou `{attachment_id}`, corpo JSON minimo e valido).
O conteudo do arquivo (`/files/{id}/content`) nao usa login, e sim o link assinado que so
`/files/{id}/link` emite: tem teste proprio.
"""

from typing import Any

MessageRoute = tuple[str, str, dict[str, Any] | None]

MESSAGE_ROUTES: list[MessageRoute] = [
    ("DELETE", "/messages/{message_id}", None),
    ("GET", "/files/{attachment_id}/link", None),
]
