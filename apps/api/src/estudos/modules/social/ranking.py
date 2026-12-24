"""Ordenacao do feed. Pontuacao simples e explicavel, sem aprendizado de maquina."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

RECENCY_WINDOW_HOURS = 48
RECENCY_MAX = 10.0
SUBJECT_BONUS = 5.0
FOLLOWED_BONUS = 3.0
COMMUNITY_BONUS = 3.0
ENGAGEMENT_CAP = 5.0


def feed_score(
    age_hours: float,
    subject_match: bool,
    author_followed: bool,
    supports: int,
    comments: int,
    community_member: bool = False,
) -> float:
    """Recencia (10 -> 0 em 48 h) + materia do aluno + autor seguido + comunidade de que participa
    + engajamento (maximo 5)."""
    recency = (RECENCY_WINDOW_HOURS - age_hours) / RECENCY_WINDOW_HOURS * RECENCY_MAX
    recency = min(RECENCY_MAX, max(0.0, recency))
    engagement = min(ENGAGEMENT_CAP, 0.5 * supports + 1.0 * comments)
    return (
        recency
        + (SUBJECT_BONUS if subject_match else 0.0)
        + (FOLLOWED_BONUS if author_followed else 0.0)
        + (COMMUNITY_BONUS if community_member else 0.0)
        + engagement
    )


@dataclass(frozen=True)
class FeedCandidate:
    id: UUID
    created_at: datetime
    age_hours: float
    subject_match: bool
    author_followed: bool
    supports: int
    comments: int
    community_member: bool = False

    @property
    def score(self) -> float:
        return feed_score(
            self.age_hours,
            self.subject_match,
            self.author_followed,
            self.supports,
            self.comments,
            self.community_member,
        )


def rank(candidates: Iterable[FeedCandidate]) -> list[FeedCandidate]:
    """Maior pontuacao primeiro; empate vai para o mais novo."""
    return sorted(candidates, key=lambda c: (c.score, c.created_at), reverse=True)
