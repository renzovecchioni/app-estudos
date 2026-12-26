"""ContextBuilder: decide O QUE o modelo ve alem da pergunta (so leitura, sem chamar o provedor).

Fontes, nesta ordem, todas opcionais (Definicoes da Fase 6):
1. nome da materia e do assunto; 2. enunciado da questao escolhida (e, so com
`reveal_official_solution`, gabarito e solucoes); 3. materiais que o usuario escolheu (so `note`
e o texto extraido de `pdf`); 4. historico (so com `use_history` E usuario adulto): assuntos da
materia com mais erros e enunciados dos erros recentes; 5. preferencias (so o texto livre; os
estilos e o nivel vao no `system`, ver `prompts`).

Nunca entram: nome, `username`, e-mail, nascimento, bio, fuso, foto, posts, comentarios,
mensagens nem dados de outros usuarios. Todo texto de usuario ou material vai dentro de
`prompts.wrap_material`. `sources_used` so lista rotulos fixos do que de fato entrou; o app mostra
`source_labels`, que tambem diz quando so parte dos materiais coube.

O que o ALUNO escolhe (texto colado, post salvo como material) pode ter conteudo de terceiros: o
texto do aceite avisa.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.ai import policy
from estudos.modules.ai.models import AiPreference
from estudos.modules.ai.prompts import (
    LABEL_HISTORY,
    LABEL_PREFERENCES,
    LABEL_SUBJECT,
    wrap_material,
)
from estudos.modules.files.models import File
from estudos.modules.learn.service import build_overview
from estudos.modules.materials.models import Material
from estudos.modules.mistakes.service import recent_statements
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import (
    get_visible_subject,
    get_visible_topic,
    visible_subjects,
)
from estudos.modules.users import clock
from estudos.modules.users.models import User

# Tetos (Definicoes da Fase 6). Cada um e uma constante para o teste e o operador acharem.
MAX_MATERIALS = 3
MAX_MATERIAL_CHARS = 8000  # total, somando os materiais incluidos
MAX_HISTORY_TOPICS = 5
MAX_HISTORY_ERRORS = 5
HISTORY_STATEMENT_CHARS = 300
TRUNCATION_NOTE = "[texto cortado pelo limite de tamanho]"

PdfText = Callable[[File], Awaitable[str | None]]

_NOT_FOUND = "Conteúdo não encontrado"
_TOO_MANY_MATERIALS = f"Escolha no máximo {MAX_MATERIALS} materiais por pedido"


@dataclass
class ContextBundle:
    """`text` vai na mensagem do usuario; `sources_used` e o que o app mostra ("usei: ...")."""

    text: str
    sources_used: list[str] = field(default_factory=list)
    materials_truncated: bool = False  # material cortado, ou de fora, pelo teto de caracteres


def source_labels(bundle: ContextBundle) -> list[str]:
    """Rótulos legíveis das fontes ("matéria", "2 materiais"), sem ids."""
    materials = sum(source.startswith("material:") for source in bundle.sources_used)
    labels = [s for s in bundle.sources_used if not s.startswith("material:")]
    if materials:
        label = "1 material" if materials == 1 else f"{materials} materiais"
        labels.append(f"{label} (só a parte inicial)" if bundle.materials_truncated else label)
    return labels


def _not_found() -> HTTPException:
    # A mesma resposta para o que nao existe e para o que e de outra pessoa.
    return HTTPException(status.HTTP_404_NOT_FOUND, _NOT_FOUND)


def _one_line(text: str, limit: int) -> str:
    line = " ".join(text.split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


async def _visible_question(
    session: AsyncSession, user: User, question_id: UUID
) -> tuple[Question, Topic, Subject]:
    row = (
        await session.execute(
            select(Question, Topic, Subject)
            .join(Topic, Question.topic_id == Topic.id)
            .join(Subject, Topic.subject_id == Subject.id)
            .where(Question.id == question_id, visible_subjects(user))
        )
    ).first()
    if row is None:
        raise _not_found()
    return row[0], row[1], row[2]


def _question_blocks(question: Question, reveal: bool) -> tuple[list[str], list[str]]:
    letters = (f"{chr(ord('A') + i)}) {choice}" for i, choice in enumerate(question.choices))
    statement = "\n".join([f"Enunciado: {question.statement}", "Alternativas:", *letters])
    blocks, sources = [wrap_material("questão", statement)], ["questão"]
    if reveal:
        official = [
            f"Gabarito: {question.correct_answer}",
            f"Solução curta: {question.short_solution}",
        ]
        if question.step_solution:
            official.append(f"Solução passo a passo: {question.step_solution}")
        blocks.append(wrap_material("solução oficial", "\n".join(official)))
        sources.append("solução oficial")
    return blocks, sources


async def _material_blocks(
    session: AsyncSession, user: User, ids: list[UUID], pdf_text: PdfText | None
) -> tuple[list[str], list[str], bool]:
    """Blocos, fontes e se o teto cortou algum material ou o deixou de fora."""
    if not ids:
        return [], [], False
    found = {
        m.id: m
        for m in await session.scalars(
            select(Material).where(Material.id.in_(ids), Material.user_id == user.id)
        )
    }
    if len(found) != len(ids):
        raise _not_found()

    blocks: list[str] = []
    sources: list[str] = []
    truncated = False
    remaining = MAX_MATERIAL_CHARS
    for material_id in ids:
        material = found[material_id]
        if remaining <= 0:
            truncated = truncated or material.kind in ("note", "pdf")
            continue
        text: str | None = None
        if material.kind == "note":
            text = material.body
        elif material.kind == "pdf" and pdf_text is not None and material.file_id is not None:
            file = await session.get(File, material.file_id)
            if file is not None and file.owner_id == user.id:
                text = await pdf_text(file)
        # `link`, `image`, `mindmap` e `exercises` nao entram no contexto.
        text = (text or "").strip()
        if not text:
            continue
        shown = text[:remaining]
        remaining -= len(shown)
        if len(shown) < len(text):
            shown = f"{shown}\n{TRUNCATION_NOTE}"
            truncated = True
        blocks.append(wrap_material(f"material: {material.title}", shown))
        sources.append(f"material:{material.id}")
    return blocks, sources, truncated


async def _history_block(session: AsyncSession, user: User, subject: Subject) -> str | None:
    overview = await build_overview(session, user, subject, "all", clock.utcnow())
    wrong = sorted(
        ((t.answered - t.correct, t) for t in overview.topics if t.answered > t.correct),
        key=lambda pair: (-pair[0], pair[1].name),
    )[:MAX_HISTORY_TOPICS]
    recent = await recent_statements(session, user, subject.id, MAX_HISTORY_ERRORS)
    parts: list[str] = []
    if wrong:
        lines = [f"- {t.name}: {errors} erros em {t.answered} respostas" for errors, t in wrong]
        parts.append("Assuntos com mais erros:\n" + "\n".join(lines))
    if recent:
        lines = [f"- {_one_line(s, HISTORY_STATEMENT_CHARS)}" for s in recent]
        parts.append("Erros recentes:\n" + "\n".join(lines))
    if not parts:
        return None
    return wrap_material(LABEL_HISTORY, "\n\n".join(parts))


async def build_context(
    session: AsyncSession,
    user: User,
    *,
    subject_id: UUID | None,
    topic_id: UUID | None,
    question_id: UUID | None,
    material_ids: Sequence[UUID],
    reveal_official_solution: bool,
    use_history: bool,
    preferences: AiPreference | None,
    pdf_text: PdfText | None = None,
) -> ContextBundle:
    """Monta o contexto autorizado. So leitura; nenhum texto vai para log.

    - Materia, assunto, questao ou material que o usuario nao ve (ou que nao existe): 404 igual.
      O assunto e a questao precisam ser da materia informada (senao, o mesmo 404); sem
      `subject_id`, materia e assunto vem da questao.
    - `material_ids` repetidos contam uma vez (vale a 1a ocorrencia); mais de
      `MAX_MATERIALS` distintos e 422 (nada e cortado em silencio).
    - Historico so entra com `use_history` E `can_use_history(user)` (nao se confia no chamador).
    - `pdf_text` e o extrator de texto de PDF (Task 7); sem ele, ou sem texto, o PDF nao entra.
    """
    ids = list(dict.fromkeys(material_ids))
    if len(ids) > MAX_MATERIALS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, _TOO_MANY_MATERIALS)

    subject = await get_visible_subject(session, user, subject_id) if subject_id else None
    topic = await get_visible_topic(session, user, topic_id) if topic_id else None
    if topic is not None and subject is not None and topic.subject_id != subject.id:
        raise _not_found()
    question = question_topic = question_subject = None
    if question_id is not None:
        question, question_topic, question_subject = await _visible_question(
            session, user, question_id
        )
        # Materia e questao precisam concordar: do contrario o pacote juntaria o nome de uma
        # materia com o assunto (e o historico) de outra. Mesma resposta de qualquer 404.
        if subject is not None and question_subject.id != subject.id:
            raise _not_found()
    topic = topic or question_topic
    if subject is None:
        subject = (
            await session.get(Subject, topic.subject_id) if topic is not None else None
        ) or question_subject

    blocks: list[str] = []
    sources: list[str] = []

    if subject is not None:
        lines = [f"Matéria: {subject.name}"]
        sources.append("matéria")
        if topic is not None:
            lines.append(f"Assunto: {topic.name}")
            sources.append("assunto")
        blocks.append(wrap_material(LABEL_SUBJECT, "\n".join(lines)))

    if question is not None:
        q_blocks, q_sources = _question_blocks(question, reveal_official_solution)
        blocks += q_blocks
        sources += q_sources

    m_blocks, m_sources, truncated = await _material_blocks(session, user, ids, pdf_text)
    blocks += m_blocks
    sources += m_sources

    if use_history and policy.can_use_history(user) and subject is not None:
        history = await _history_block(session, user, subject)
        if history is not None:
            blocks.append(history)
            sources.append("histórico")

    if preferences is not None and (
        preferences.styles or preferences.education_level or preferences.notes
    ):
        sources.append("preferências")
        if preferences.notes:
            blocks.append(wrap_material(LABEL_PREFERENCES, preferences.notes))

    return ContextBundle(
        text="\n\n".join(blocks), sources_used=sources, materials_truncated=truncated
    )
