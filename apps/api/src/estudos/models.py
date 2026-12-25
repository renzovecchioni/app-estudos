"""Registro de todos os modelos (usado pelo Alembic e pelos testes)."""

from estudos.core.db import Base
from estudos.core.jobs import Job
from estudos.modules.activity.models import ActivityDay
from estudos.modules.ai.models import (
    AiConsent,
    AiConversation,
    AiGeneration,
    AiMessage,
    AiMessageFile,
    AiPreference,
    AiUsage,
    Recording,
    RecordingSegment,
)
from estudos.modules.attempts.models import Attempt
from estudos.modules.auth.models import RefreshToken
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Invitation,
    Message,
    MessageAttachment,
    MessageMention,
    MessageReaction,
)
from estudos.modules.exams.models import Exam
from estudos.modules.files.models import File
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.mistakes.models import Mistake
from estudos.modules.moderation.models import Report
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.questions.models import Question, SavedQuestion
from estudos.modules.reviews.models import Review
from estudos.modules.settings.models import UserSettings
from estudos.modules.social.models import (
    Comment,
    Post,
    PostAnswer,
    PostAttachment,
    PostSupport,
    SavedPost,
)
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.users.models import User

__all__ = [
    "ActivityDay",
    "AiConsent",
    "AiConversation",
    "AiGeneration",
    "AiMessage",
    "AiMessageFile",
    "AiPreference",
    "AiUsage",
    "Attempt",
    "Base",
    "Block",
    "Channel",
    "ChannelMember",
    "Comment",
    "Community",
    "CommunityMember",
    "Enrollment",
    "Exam",
    "File",
    "Flashcard",
    "Follow",
    "Invitation",
    "Job",
    "Material",
    "Message",
    "MessageAttachment",
    "MessageMention",
    "MessageReaction",
    "Mistake",
    "Post",
    "PostAnswer",
    "PostAttachment",
    "PostSupport",
    "Question",
    "Recording",
    "RecordingSegment",
    "RefreshToken",
    "Report",
    "Review",
    "SavedPost",
    "SavedQuestion",
    "StudySession",
    "Subject",
    "Topic",
    "User",
    "UserSettings",
]
