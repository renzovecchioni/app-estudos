"""Lista UNICA das rotas que recebem uma mensagem (pelo id ou pelo anexo dela).

`tests/test_messages.py::test_every_message_route_returns_404_when_not_readable` le esta lista, e
`test_message_route_matrix_is_complete` falha se uma rota com `{message_id}` ficar de fora: toda
rota nova entra AQUI, na task que a cria. `community_routes.py` tambem a inclui.

Cada item: (metodo, caminho com `{message_id}` ou `{attachment_id}`, corpo JSON minimo e valido;
os textos do corpo sao preenchidos como o caminho).
`{code}` (reacao) e preenchido com um codigo valido, sempre o mesmo, tambem no id que nao existe.
Todos os cenarios das matrizes sao de mensagem ilegivel (404); quem le sem ser membro tem 403 em
`tests/test_reactions.py`.
O conteudo do arquivo (`/files/{id}/content`) nao usa login, e sim o link assinado que so
`/files/{id}/link` emite: tem teste proprio.
"""

from typing import Any

MessageRoute = tuple[str, str, dict[str, Any] | None]

MESSAGE_ROUTES: list[MessageRoute] = [
    ("DELETE", "/messages/{message_id}", None),
    ("PUT", "/messages/{message_id}/reactions/{code}", None),
    ("DELETE", "/messages/{message_id}/reactions/{code}", None),
    # A materia nao existe, mas a mensagem vem primeiro: o 404 e sempre o da mensagem.
    (
        "POST",
        "/messages/{message_id}/save-to-subject",
        {"subject_id": "00000000-0000-4000-8000-000000000000"},
    ),
    # O alvo vai no corpo: mensagem ilegivel e o mesmo 404 de uma inexistente.
    ("POST", "/reports", {"target_type": "message", "target_id": "{message_id}", "reason": "spam"}),
    ("GET", "/files/{attachment_id}/link", None),
]
