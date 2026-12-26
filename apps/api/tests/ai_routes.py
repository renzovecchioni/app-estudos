"""Lista UNICA das rotas de IA (`/ai/*` e `/recordings*`): quem pode chamar e o que respondem.

`tests/test_ai_retention.py` percorre a lista com cada ator (`test_every_ai_route_vs_actors`) e
falha se uma rota registrada no app ficar de fora (`test_route_matrix_is_complete`): toda rota nova
entra AQUI, na task que a cria. O caminho e o mesmo registrado no FastAPI (com `{conversation_id}`
etc.) e `body` e o corpo JSON minimo e valido.

Respostas esperadas, nesta ordem de precedencia:
- sem token: 401 em todas;
- sem consentimento ativo: 403 `consent_required` se `needs_consent`, 2xx se nao;
- sem provedor configurado: 503 se `provider`;
- recurso de outro usuario (`actor="owner"`): 404 com `not_found`, igual ao de um id inexistente.
"""

import re
from dataclasses import dataclass
from typing import Any, Literal

from estudos.modules.ai.consent import CONSENT_VERSION

# `user`: qualquer usuario autenticado, sobre os proprios dados. `owner`: so o dono do recurso do
# caminho (para os outros, 404).
Actor = Literal["user", "owner"]

NOT_FOUND = {
    "conversation_id": "Conversa não encontrada",
    "ai_message_id": "Mensagem não encontrada",
    "generation_id": "Geração não encontrada",
    "recording_id": "Gravação não encontrada",
}


@dataclass(frozen=True)
class AiRoute:
    method: str
    path: str
    actor: Actor
    needs_consent: bool
    body: dict[str, Any] | None = None
    # Quem a rota exige configurado, mesmo quando so o worker o chama.
    provider: Literal["llm", "transcriber"] | None = None

    @property
    def param(self) -> str | None:
        """Nome do parametro do caminho (`conversation_id`, ...)."""
        found = re.search(r"{(\w+)}", self.path)
        return found[1] if found else None

    @property
    def not_found(self) -> str | None:
        """Mensagem do 404 para o recurso de outro usuario."""
        return NOT_FOUND[self.param] if self.actor == "owner" else None

    def url(self, target: object) -> str:
        return self.path.replace(f"{{{self.param}}}", str(target)) if self.param else self.path


AI_ROUTES: list[AiRoute] = [
    AiRoute("GET", "/ai/usage", actor="user", needs_consent=False),
    AiRoute("GET", "/ai/consent", actor="user", needs_consent=False),
    AiRoute("PUT", "/ai/consent", actor="user", needs_consent=False, body={"accept": True}),
    # So muda o historico de um aceite ativo: nunca reativa um aceite revogado.
    AiRoute("PATCH", "/ai/consent", actor="user", needs_consent=True, body={"use_history": False}),
    AiRoute("DELETE", "/ai/consent", actor="user", needs_consent=False),
    AiRoute("GET", "/ai/preferences", actor="user", needs_consent=False),
    AiRoute(
        "PUT", "/ai/preferences", actor="user", needs_consent=False, body={"styles": ["concise"]}
    ),
    AiRoute("DELETE", "/ai/preferences", actor="user", needs_consent=False),
    # Quem revogou o consentimento precisa conseguir apagar tudo.
    AiRoute("DELETE", "/ai/data", actor="user", needs_consent=False),
    AiRoute("POST", "/ai/conversations", actor="user", needs_consent=True, body={}),
    AiRoute("GET", "/ai/conversations", actor="user", needs_consent=True),
    AiRoute("GET", "/ai/conversations/{conversation_id}", actor="owner", needs_consent=True),
    AiRoute("DELETE", "/ai/conversations/{conversation_id}", actor="owner", needs_consent=True),
    AiRoute(
        "POST",
        "/ai/conversations/{conversation_id}/messages",
        actor="owner",
        needs_consent=True,
        body={"text": "Oi", "mode": "free"},
        provider="llm",
    ),
    AiRoute(
        "POST",
        "/ai/messages/{ai_message_id}/save-to-subject",
        actor="owner",
        needs_consent=True,
        body={"subject_id": "00000000-0000-4000-8000-000000000001"},
    ),
    AiRoute(
        "POST",
        "/ai/generations",
        actor="user",
        needs_consent=True,
        body={
            "subject_id": "00000000-0000-4000-8000-000000000001",
            "kind": "summary",
            "free_text": "Texto",
        },
        provider="llm",
    ),
    AiRoute("GET", "/ai/generations", actor="user", needs_consent=True),
    AiRoute("GET", "/ai/generations/{generation_id}", actor="owner", needs_consent=True),
    AiRoute(
        "PATCH",
        "/ai/generations/{generation_id}",
        actor="owner",
        needs_consent=True,
        body={"result": {"title": "T", "sections": [{"heading": "S", "text": "Texto"}]}},
    ),
    AiRoute("DELETE", "/ai/generations/{generation_id}", actor="owner", needs_consent=True),
    AiRoute(
        "POST",
        "/ai/generations/{generation_id}/save",
        actor="owner",
        needs_consent=True,
        body={"subject_id": "00000000-0000-4000-8000-000000000001"},
    ),
    AiRoute(
        "POST",
        "/recordings",
        actor="user",
        needs_consent=True,
        body={
            "subject_id": "00000000-0000-4000-8000-000000000001",
            "consent_recording": True,
            "consent_version": CONSENT_VERSION,
        },
        provider="transcriber",
    ),
    AiRoute("GET", "/recordings", actor="user", needs_consent=True),
    AiRoute("GET", "/recordings/{recording_id}", actor="owner", needs_consent=True),
    AiRoute(
        "PATCH",
        "/recordings/{recording_id}",
        actor="owner",
        needs_consent=True,
        body={"title": "Aula 1"},
    ),
    AiRoute("DELETE", "/recordings/{recording_id}", actor="owner", needs_consent=True),
    AiRoute(
        "PUT",
        "/recordings/{recording_id}/notes",
        actor="owner",
        needs_consent=True,
        body={"notes": [{"t_ms": 0, "text": "Nota"}]},
    ),
    # Multipart (`file` e `duration_ms`), nao JSON: quem percorre a matriz monta o formulario.
    AiRoute("POST", "/recordings/{recording_id}/audio", actor="owner", needs_consent=True),
    AiRoute("GET", "/recordings/{recording_id}/transcript", actor="owner", needs_consent=True),
    AiRoute(
        "PATCH",
        "/recordings/{recording_id}/output",
        actor="owner",
        needs_consent=True,
        body={
            "output": {
                "summary": {"text": "Resumo", "refs": [], "needs_review": False},
                "concepts": [],
                "formulas": [],
                "examples": [],
                "important_points": [],
                "review_questions": [],
                "flashcards": [],
            }
        },
    ),
    AiRoute(
        "POST",
        "/recordings/{recording_id}/save",
        actor="owner",
        needs_consent=True,
        body={"subject_id": "00000000-0000-4000-8000-000000000001", "parts": ["summary"]},
    ),
    AiRoute(
        "POST",
        "/recordings/{recording_id}/retry",
        actor="owner",
        needs_consent=True,
        provider="llm",
    ),
]


def route_id(route: AiRoute) -> str:
    return f"{route.method} {route.path}"
