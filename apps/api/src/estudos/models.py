"""Registro de todos os modelos (usado pelo Alembic e pelos testes)."""

from estudos.core.db import Base
from estudos.modules.attempts.models import Attempt
from estudos.modules.auth.models import RefreshToken
from estudos.modules.files.models import File
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.mistakes.models import Mistake
from estudos.modules.questions.models import Question, SavedQuestion
from estudos.modules.reviews.models import Review
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.users.models import User

__all__ = [
    "Attempt",
    "Base",
    "Enrollment",
    "File",
    "Flashcard",
    "Material",
    "Mistake",
    "Question",
    "RefreshToken",
    "Review",
    "SavedQuestion",
    "StudySession",
    "Subject",
    "Topic",
    "User",
]
