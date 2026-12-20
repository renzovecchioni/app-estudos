import sys
from pathlib import Path

import pytest
from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.questions.importer import parse_pair
from estudos.modules.questions.models import Question

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from import_questions import save  # noqa: E402

QUESTOES = """\
Disciplina: Probabilidade
Assunto: Probabilidade condicional
Origem: inspirada em ENEM 2022
Licença: autoral (baseada em prova pública)

1. Sendo P(A∩B) = 0,12 e P(B) = 0,4,
qual é P(A|B)?
A) 0,3
B) 0,48
C) 0,12
Gabarito: A

2. Um dado justo é lançado. Qual a chance de sair par?
A) 1/2
B) 1/3
Gabarito: A
Origem: autoral
"""

SOLUCOES = """\
1.
Curta: P(A|B) = 0,12/0,4 = 0,3.
Passo a passo:
1) A condição é B.
2) Denominador é P(B).
3) 0,12 / 0,4 = 0,3.

2.
Curta: 3 pares em 6.
Passo a passo:
1) Pares: 2, 4, 6.
2) 3/6 = 1/2.
"""


def test_parse_ok():
    r = parse_pair(QUESTOES, SOLUCOES)
    assert r.errors == []
    q1, q2 = r.questions
    assert (q1.subject, q1.topic) == ("Probabilidade", "Probabilidade condicional")
    assert q1.statement == "Sendo P(A∩B) = 0,12 e P(B) = 0,4,\nqual é P(A|B)?"
    assert q1.choices == ["0,3", "0,48", "0,12"]
    assert q1.correct_answer == "0,3"
    assert q1.source == "inspirada em ENEM 2022"
    assert q1.license == "autoral (baseada em prova pública)"
    # passos numerados "2)" dentro da solucao nao quebram o bloco
    assert q1.step_solution.splitlines() == [
        "1) A condição é B.",
        "2) Denominador é P(B).",
        "3) 0,12 / 0,4 = 0,3.",
    ]
    assert q2.source == "autoral"  # sobrescreve o cabecalho


def test_parse_reports_all_errors():
    questoes = """\
Disciplina: Probabilidade
Assunto: Teste

1. Sem gabarito
A) x
B) y

2. Gabarito fora das alternativas
A) x
B) y
Gabarito: D

3. Sem solucao
A) x
B) y
Gabarito: A
"""
    solucoes = "1.\nCurta: a\nPasso a passo: b\n\n2.\nCurta: a\n\n9.\nCurta: z\n"
    errors = "\n".join(parse_pair(questoes, solucoes).errors)
    assert "questao 1: sem 'Gabarito" in errors
    assert "questao 2: gabarito 'D'" in errors
    assert "questao 3" in errors  # sem origem
    assert "solucao 9" in errors


PER_QUESTION_HEADERS = """\
Disciplina: Física
Assunto: Velocidade média
Origem: inspirada em provas do ENEM
Licenca: autoral

1. Um carro percorre 120 km em 2 h. Qual a velocidade média?
A) 60 km/h
B) 240 km/h
Gabarito: A

Disciplina: História
Assunto: Coronelismo
Origem: inspirada em provas do ENEM

2. O coronelismo se baseava em:
A) voto de cabresto
B) voto direto e secreto
Gabarito: A
"""


def test_header_before_each_question_and_no_solutions():
    r = parse_pair(PER_QUESTION_HEADERS, None)
    assert r.errors == []
    q1, q2 = r.questions
    assert (q1.subject, q1.topic, q1.license) == ("Física", "Velocidade média", "autoral")
    # o cabecalho da questao 1 nao vaza para a 2
    assert (q2.subject, q2.topic, q2.license) == ("História", "Coronelismo", None)
    assert q1.short_solution is None and q1.step_solution is None


async def test_save_refuses_questions_without_solutions():
    r = parse_pair(PER_QUESTION_HEADERS, None)
    async with SessionLocal() as s:
        with pytest.raises(ValueError):
            await save(s, r)


def test_parse_header_missing_topic():
    r = parse_pair("Disciplina: Física\n\n1. Pergunta\nA) x\nB) y\nGabarito: A\n", None)
    assert r.errors == ["questao 1: sem 'Assunto:' antes da questao"]


def test_parse_missing_solution_text():
    r = parse_pair(QUESTOES, "1.\nCurta: x\n")
    assert r.errors == ["questao 2: sem solucao no arquivo de solucoes"]


def test_step_solution_is_optional():
    r = parse_pair(QUESTOES, "1.\nCurta: x\n\n2.\nCurta: y\nPasso a passo:\n")
    assert r.errors == []
    assert [q.short_solution for q in r.questions] == ["x", "y"]
    assert [q.step_solution for q in r.questions] == [None, None]


def test_short_solution_is_required():
    r = parse_pair(QUESTOES, "1.\nPasso a passo: so isso\n\n2.\nCurta: y\n")
    assert r.errors == ["questao 1: solucao sem 'Curta:'"]


async def test_save_is_idempotent():
    result = parse_pair(QUESTOES, SOLUCOES)
    async with SessionLocal() as s:
        assert await save(s, result) == 2
    async with SessionLocal() as s:
        assert await save(s, result) == 0
        rows = (await s.scalars(select(Question))).all()
    assert len(rows) == 2
