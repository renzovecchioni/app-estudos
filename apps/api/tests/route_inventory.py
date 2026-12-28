"""Lista UNICA de todas as rotas HTTP da API, com quem pode chama-las.

`tests/test_route_inventory.py` falha se o OpenAPI e esta lista divergirem: toda rota nova entra
AQUI (e, se for `audience`, tambem na matriz do contexto dela).

- `public`: responde sem `Authorization`;
- `self`: exige token e so age em nome de quem chama (dados proprios, ou perfis que o proprio
  contrato publica pelo `username`). Os `id`/`username` de outra pessoa no caminho (bloquear,
  seguir, perfil) sao o alvo da acao, nao um recurso privado dela;
- `owner`: o recurso do caminho pertence a alguem; para os outros, 404;
- `audience`: quem le depende de visibilidade ou papel. Coberta por uma das matrizes
  `tests/{post,comment,community,channel,message,ai}_routes.py`.

O WebSocket `/ws` nao aparece no OpenAPI (contrato no ADR 0002, testes em `test_realtime.py`).
"""

from typing import Literal

Access = Literal["public", "self", "owner", "audience"]

_ROUTES: dict[Access, str] = {
    "public": """
        GET /health
        POST /auth/register
        POST /auth/login
        POST /auth/refresh
        POST /auth/logout
        GET /files/{file_id}/content
    """,
    "self": """
        GET /me
        PATCH /me
        PUT /me/avatar
        GET /subjects
        POST /subjects
        GET /enrollments
        GET /questions
        POST /questions
        POST /attempts
        GET /mistakes
        GET /today
        POST /today/redistribute
        GET /stats/topics
        GET /stats/first-try-rate
        POST /study-sessions
        GET /learn/subjects
        GET /learn/overview
        POST /files
        POST /materials
        GET /materials
        POST /flashcards
        GET /flashcards
        GET /settings
        PATCH /settings
        POST /exams
        GET /exams
        GET /activity/streak
        GET /activity/calendar
        GET /blocks
        PUT /blocks/{user_id}
        DELETE /blocks/{user_id}
        PUT /profiles/{username}/follow
        DELETE /profiles/{username}/follow
        GET /follow-requests
        POST /follow-requests/{user_id}/accept
        POST /follow-requests/{user_id}/reject
        GET /profiles/{username}/followers
        GET /profiles/{username}/following
        GET /profiles/{username}
        GET /profiles/{username}/posts
        POST /posts
        GET /feed
        GET /saved-posts
        GET /search
        POST /communities
        GET /communities
        GET /invitations
    """,
    "owner": """
        GET /subjects/{subject_id}/topics
        POST /subjects/{subject_id}/topics
        PUT /enrollments/{subject_id}
        GET /learn/subjects/{subject_id}/overview
        GET /learn/subjects/{subject_id}/questions
        GET /learn/subjects/{subject_id}/attempts
        GET /questions/{question_id}
        GET /questions/{question_id}/solution
        PUT /questions/{question_id}/saved
        DELETE /questions/{question_id}/saved
        POST /mistakes/{mistake_id}/confirm
        DELETE /files/{file_id}
        DELETE /materials/{material_id}
        DELETE /flashcards/{card_id}
        PATCH /exams/{exam_id}
        DELETE /exams/{exam_id}
        PUT /invitations/{invitation_id}
        DELETE /invitations/{invitation_id}
    """,
    "audience": """
        GET /files/{file_id}/link
        GET /posts/{post_id}
        DELETE /posts/{post_id}
        PUT /posts/{post_id}/support
        DELETE /posts/{post_id}/support
        PUT /posts/{post_id}/saved
        DELETE /posts/{post_id}/saved
        POST /posts/{post_id}/save-to-subject
        POST /posts/{post_id}/answer
        GET /posts/{post_id}/comments
        POST /posts/{post_id}/comments
        DELETE /comments/{comment_id}
        PUT /comments/{comment_id}/mark
        POST /reports
        GET /communities/{community_id}
        PATCH /communities/{community_id}
        DELETE /communities/{community_id}
        POST /communities/{community_id}/join
        DELETE /communities/{community_id}/membership
        GET /communities/{community_id}/members
        GET /communities/{community_id}/requests
        PUT /communities/{community_id}/requests/{user_id}
        PUT /communities/{community_id}/members/{user_id}/role
        DELETE /communities/{community_id}/members/{user_id}
        GET /communities/{community_id}/bans
        PUT /communities/{community_id}/bans/{user_id}
        DELETE /communities/{community_id}/bans/{user_id}
        GET /communities/{community_id}/channels
        POST /communities/{community_id}/channels
        POST /communities/{community_id}/invitations
        GET /communities/{community_id}/invitations
        PATCH /channels/{channel_id}
        DELETE /channels/{channel_id}
        GET /channels/{channel_id}/members
        PUT /channels/{channel_id}/members/{user_id}
        DELETE /channels/{channel_id}/members/{user_id}
        GET /channels/{channel_id}/messages
        POST /channels/{channel_id}/messages
        DELETE /messages/{message_id}
        PUT /messages/{message_id}/reactions/{code}
        DELETE /messages/{message_id}/reactions/{code}
        POST /messages/{message_id}/save-to-subject
        GET /ai/usage
        GET /ai/consent
        PUT /ai/consent
        PATCH /ai/consent
        DELETE /ai/consent
        GET /ai/preferences
        PUT /ai/preferences
        DELETE /ai/preferences
        DELETE /ai/data
        POST /ai/conversations
        GET /ai/conversations
        GET /ai/conversations/{conversation_id}
        DELETE /ai/conversations/{conversation_id}
        POST /ai/conversations/{conversation_id}/messages
        POST /ai/messages/{ai_message_id}/save-to-subject
        POST /ai/generations
        GET /ai/generations
        GET /ai/generations/{generation_id}
        PATCH /ai/generations/{generation_id}
        DELETE /ai/generations/{generation_id}
        POST /ai/generations/{generation_id}/save
        POST /recordings
        GET /recordings
        GET /recordings/{recording_id}
        PATCH /recordings/{recording_id}
        DELETE /recordings/{recording_id}
        PUT /recordings/{recording_id}/notes
        POST /recordings/{recording_id}/audio
        GET /recordings/{recording_id}/transcript
        PATCH /recordings/{recording_id}/output
        POST /recordings/{recording_id}/save
        POST /recordings/{recording_id}/retry
    """,
}

_PAIRS: list[tuple[tuple[str, str], Access]] = [
    (tuple(line.split()), access)
    for access, block in _ROUTES.items()
    for line in block.strip().splitlines()
]
CLASSIFIED: dict[tuple[str, str], Access] = dict(_PAIRS)
assert len(CLASSIFIED) == len(_PAIRS), "rota repetida em route_inventory.py"
