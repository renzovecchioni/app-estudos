"""Importa questoes de pares de arquivos .txt para o catalogo (idempotente).

Uso:
    .venv/bin/python scripts/import_questions.py <arquivo|pasta> [--solucoes <arq>] [--dry-run]

Numa pasta, cada `<nome>.questoes.txt` precisa de um `<nome>.solucoes.txt`.
Arquivo com qualquer erro nao e importado: corrija e rode de novo.
Formato documentado em estudos/modules/questions/importer.py.
"""

import argparse
import asyncio
import sys
from pathlib import Path
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos import models  # noqa: F401  (registra todas as tabelas no mapper)
from estudos.core.db import SessionLocal, engine
from estudos.modules.questions.importer import ParseResult, parse_pair
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject, Topic


async def _topic_id(session: AsyncSession, subject_name: str, topic_name: str) -> UUID:
    subject = await session.scalar(
        select(Subject).where(Subject.name == subject_name, Subject.owner_id.is_(None))
    )
    if subject is None:
        subject = Subject(name=subject_name, owner_id=None)
        session.add(subject)
        await session.flush()
    topic = await session.scalar(
        select(Topic).where(Topic.subject_id == subject.id, Topic.name == topic_name)
    )
    if topic is None:
        topic = Topic(subject_id=subject.id, name=topic_name)
        session.add(topic)
        await session.flush()
    return topic.id


async def save(session: AsyncSession, result: ParseResult) -> int:
    """Grava as questoes do resultado; ignora enunciados que ja existem no assunto."""
    if any(q.short_solution is None for q in result.questions):
        raise ValueError("questoes sem solucao curta: nao gravadas")
    created = 0
    for q in result.questions:
        topic_id = await _topic_id(session, q.subject, q.topic)
        exists = await session.scalar(
            select(Question.id).where(
                Question.topic_id == topic_id, Question.statement == q.statement
            )
        )
        if exists:
            continue
        session.add(
            Question(
                topic_id=topic_id,
                statement=q.statement,
                choices=q.choices,
                correct_answer=q.correct_answer,
                short_solution=q.short_solution,
                step_solution=q.step_solution,
                source=q.source,
                license=q.license,
            )
        )
        created += 1
    await session.commit()
    return created


Job = tuple[str, ParseResult | None, str | None]  # (nome, resultado, erro de arquivo)


def load_jobs(target: Path, solutions: Path | None, dry_run: bool) -> list[Job]:
    """Le e valida os arquivos (sincrono: so toca em disco, nao no banco).

    `target` e um arquivo de questoes ou uma pasta com pares `<nome>.questoes.txt` /
    `<nome>.solucoes.txt`. Sem arquivo de solucoes, so o --dry-run segue (valida as questoes).
    """
    if target.is_dir():
        pairs = [
            (
                q.name.removesuffix(".questoes.txt"),
                q,
                target / q.name.replace("questoes", "solucoes"),
            )
            for q in sorted(target.glob("*.questoes.txt"))
        ]
    else:
        pairs = [(target.stem, target, solutions)]

    jobs: list[Job] = []
    for name, qfile, sfile in pairs:
        if sfile is not None and not sfile.exists():
            sfile = None
        if sfile is None and not dry_run:
            jobs.append((name, None, "arquivo de solucoes nao encontrado (use --solucoes)"))
            continue
        solutions_text = sfile.read_text(encoding="utf-8") if sfile else None
        jobs.append((name, parse_pair(qfile.read_text(encoding="utf-8"), solutions_text), None))
    return jobs


async def run(jobs: list[Job], dry_run: bool) -> bool:
    """Grava os arquivos validos e imprime o relatorio. Devolve True se houve algum erro."""
    failed = False
    async with SessionLocal() as session:
        for name, result, file_error in jobs:
            if result is None or result.errors:
                failed = True
                print(f"[ERRO] {name}: nada importado")
                for err in [file_error] if result is None else result.errors:
                    print(f"    - {err}")
            elif dry_run:
                no_sol = any(q.short_solution is None for q in result.questions)
                note = ", SEM solucoes" if no_sol else ""
                print(f"[ok]   {name}: {len(result.questions)} questoes validas (dry-run{note})")
            else:
                created = await save(session, result)
                print(f"[ok]   {name}: {created} novas de {len(result.questions)}")
    await engine.dispose()
    return failed


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("target", type=Path, help="arquivo de questoes ou pasta com os pares .txt")
    ap.add_argument("--solucoes", type=Path, help="arquivo de solucoes (quando target e arquivo)")
    ap.add_argument("--dry-run", action="store_true", help="valida sem gravar no banco")
    args = ap.parse_args()
    all_jobs = load_jobs(args.target, args.solucoes, args.dry_run)
    if not all_jobs:
        sys.exit(f"nenhum *.questoes.txt em {args.target}")
    sys.exit(1 if asyncio.run(run(all_jobs, args.dry_run)) else 0)
