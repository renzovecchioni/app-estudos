"""Lista UNICA das rotas de IA (`/ai/*` e `/recordings*`), com quem pode chamar e se
exigem consentimento.

`tests/test_ai_quota.py::test_every_ai_route_is_listed` falha se uma rota registrada no app ficar
de fora: toda rota nova entra AQUI, na task que a cria. O caminho e o mesmo registrado no FastAPI
(com `{conversation_id}` etc.) e `body` e o corpo JSON minimo e valido.
"""

from dataclasses import dataclass
from typing import Any, Literal

# `user`: qualquer usuario autenticado, sobre os proprios dados. `owner`: so o dono do recurso do
# caminho (para os outros, 404).
Actor = Literal["user", "owner"]


@dataclass(frozen=True)
class AiRoute:
    method: str
    path: str
    actor: Actor
    needs_consent: bool
    body: dict[str, Any] | None = None


AI_ROUTES: list[AiRoute] = [
    AiRoute("GET", "/ai/usage", actor="user", needs_consent=False),
    AiRoute("GET", "/ai/consent", actor="user", needs_consent=False),
    AiRoute("PUT", "/ai/consent", actor="user", needs_consent=False, body={"accept": True}),
    AiRoute("DELETE", "/ai/consent", actor="user", needs_consent=False),
    AiRoute("GET", "/ai/preferences", actor="user", needs_consent=False),
    AiRoute(
        "PUT", "/ai/preferences", actor="user", needs_consent=False, body={"styles": ["concise"]}
    ),
    AiRoute("DELETE", "/ai/preferences", actor="user", needs_consent=False),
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
            "consent_version": "2026-12",
        },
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
    AiRoute("POST", "/recordings/{recording_id}/retry", actor="owner", needs_consent=True),
]


def route_id(route: AiRoute) -> str:
    return f"{route.method} {route.path}"
