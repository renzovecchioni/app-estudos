"""Popula o catalogo com questoes AUTORAIS de Probabilidade (idempotente).

Uso: uv run python scripts/seed.py
Nao copie questoes de livros/provas aqui: a origem do banco de questoes ainda e uma
decisao em aberto do produto (ver CLAUDE.md, item 6).
"""

import asyncio

from sqlalchemy import select

from estudos import models  # noqa: F401  (registra todas as tabelas no mapper)
from estudos.core.db import SessionLocal, engine
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic

SOURCE = "seed-autoral"
LICENSE = "autoral (projeto)"

# (assunto, enunciado, alternativas, resposta, solucao curta, passo a passo)
QUESTIONS = [
    (
        "Probabilidade condicional",
        "Sendo P(A∩B) = 0,12 e P(B) = 0,4, qual é P(A|B)?",
        ["0,3", "0,48", "0,12", "0,03"],
        "0,3",
        "P(A|B) = P(A∩B)/P(B) = 0,12/0,4 = 0,3.",
        "1) A condição é B: já sabemos que B ocorreu.\n"
        "2) Então o denominador é P(B), não P(A).\n"
        "3) P(A|B) = 0,12 / 0,4 = 0,3.",
    ),
    (
        "Probabilidade condicional",
        "Sendo P(A∩B) = 0,12, P(A) = 0,5 e P(B) = 0,4, qual é P(B|A)?",
        ["0,24", "0,3", "0,6", "0,12"],
        "0,24",
        "P(B|A) = P(A∩B)/P(A) = 0,12/0,5 = 0,24.",
        "1) Agora a condição é A: já sabemos que A ocorreu.\n"
        "2) O denominador passa a ser P(A) = 0,5.\n"
        "3) P(B|A) = 0,12 / 0,5 = 0,24. Note que difere de P(A|B) = 0,3.",
    ),
    (
        "Probabilidade condicional",
        "Um dado justo é lançado e sabe-se que saiu um número par. "
        "Qual a probabilidade de o número ser maior que 3?",
        ["1/2", "2/3", "1/3", "1/6"],
        "2/3",
        "Pares: {2, 4, 6}. Maiores que 3 entre eles: {4, 6}. Logo 2/3.",
        "1) O espaço amostral reduz para os pares: {2, 4, 6} (3 casos).\n"
        "2) Favoráveis dentro dele: 4 e 6 (2 casos).\n"
        "3) Probabilidade = 2/3.",
    ),
    (
        "Probabilidade condicional",
        "Uma urna tem 3 bolas vermelhas e 2 azuis. Retiram-se duas bolas, uma após a outra, "
        "sem reposição. Sabendo que a primeira foi vermelha, qual a probabilidade de a "
        "segunda também ser vermelha?",
        ["1/2", "3/5", "2/5", "3/10"],
        "1/2",
        "Restam 2 vermelhas em 4 bolas: 2/4 = 1/2.",
        "1) A primeira vermelha já saiu e não volta à urna.\n"
        "2) Restam 4 bolas, sendo 2 vermelhas.\n"
        "3) P = 2/4 = 1/2.",
    ),
    (
        "Probabilidade condicional",
        "Em uma turma, 60% estudam inglês e 30% estudam inglês e espanhol. "
        "Entre os que estudam inglês, que fração estuda também espanhol?",
        ["50%", "30%", "18%", "60%"],
        "50%",
        "P(espanhol | inglês) = 0,3/0,6 = 0,5 = 50%.",
        "1) A condição é estudar inglês (60% da turma).\n"
        "2) Dentro dela, quem também estuda espanhol é 30% da turma.\n"
        "3) 0,3 / 0,6 = 0,5.",
    ),
    (
        "Eventos independentes",
        "Se A e B são independentes, P(A) = 0,5 e P(B) = 0,2, qual é P(A∩B)?",
        ["0,1", "0,7", "0,25", "0,3"],
        "0,1",
        "Independentes: P(A∩B) = P(A)·P(B) = 0,5·0,2 = 0,1.",
        "1) Independência significa P(A∩B) = P(A)·P(B).\n2) 0,5 × 0,2 = 0,1.",
    ),
    (
        "Eventos independentes",
        "Uma moeda justa é lançada duas vezes. Qual a probabilidade de saírem duas caras?",
        ["1/4", "1/2", "1/3", "3/4"],
        "1/4",
        "Lançamentos independentes: 1/2 · 1/2 = 1/4.",
        "1) Cada lançamento não influencia o outro.\n2) P = 1/2 × 1/2 = 1/4.",
    ),
    (
        "Eventos independentes",
        "A e B são independentes, com P(A) = 0,3 e P(B) = 0,5. Qual é P(A∪B)?",
        ["0,65", "0,8", "0,15", "0,35"],
        "0,65",
        "P(A∪B) = P(A) + P(B) − P(A)·P(B) = 0,3 + 0,5 − 0,15 = 0,65.",
        "1) P(A∪B) = P(A) + P(B) − P(A∩B).\n"
        "2) Independentes: P(A∩B) = 0,3 × 0,5 = 0,15.\n"
        "3) 0,3 + 0,5 − 0,15 = 0,65.",
    ),
]


async def main() -> None:
    async with SessionLocal() as s:
        subject = await s.scalar(
            select(Subject).where(Subject.name == "Probabilidade", Subject.owner_id.is_(None))
        )
        if subject is None:
            subject = Subject(name="Probabilidade", owner_id=None)
            s.add(subject)
            await s.flush()

        created = 0
        topics: dict[str, Topic] = {}
        for topic_name, stmt, choices, answer, short, steps in QUESTIONS:
            topic = topics.get(topic_name) or await s.scalar(
                select(Topic).where(Topic.subject_id == subject.id, Topic.name == topic_name)
            )
            if topic is None:
                topic = Topic(subject_id=subject.id, name=topic_name)
                s.add(topic)
                await s.flush()
            topics[topic_name] = topic

            exists = await s.scalar(
                select(Question.id).where(Question.topic_id == topic.id, Question.statement == stmt)
            )
            if exists:
                continue
            s.add(
                Question(
                    topic_id=topic.id,
                    statement=stmt,
                    choices=choices,
                    correct_answer=answer,
                    short_solution=short,
                    step_solution=steps,
                    source=SOURCE,
                    license=LICENSE,
                )
            )
            created += 1
        await s.commit()
        print(f"seed ok: {created} questoes novas")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
