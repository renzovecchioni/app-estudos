"""Leitura e validacao de questoes a partir de arquivos .txt (sem acesso ao banco).

Formato do arquivo de questoes (`<topico>.questoes.txt`):

    Disciplina: Probabilidade
    Assunto: Probabilidade condicional
    Origem: inspirada em ENEM 2022
    Licenca: autoral (baseada em prova publica)

    1. Enunciado, podendo ocupar varias linhas.
    A) primeira alternativa
    B) segunda alternativa
    Gabarito: B

    2. ...

Formato do arquivo de solucoes (`<topico>.solucoes.txt`), com a mesma numeracao. A solucao
curta e obrigatoria; `Passo a passo:` e opcional (fica vazio ate ser escrito):

    1.
    Curta: Resposta direta.
    Passo a passo:
    1) Primeiro passo.
    2) Segundo passo.

O cabecalho pode vir uma vez no topo (vale para todas as questoes) ou repetido antes de cada
questao (uma linha `Disciplina:` abre um cabecalho novo). Dentro de uma questao, uma linha
`Origem:` ou `Licenca:` substitui o valor do cabecalho.
"""

import re
import unicodedata
from dataclasses import dataclass, field

CHOICE_RE = re.compile(r"^\s*([A-Ea-e])\s*[).]\s*(.*)$")
NUMBER_RE = re.compile(r"^\s*(\d+)\s*[.)]\s*(.*)$")
FIELD_RE = re.compile(r"^\s*([^:\n]{1,30}):\s*(.*)$")
# Na solucao, 'N.' so abre um bloco sozinho na linha ou seguido de 'Curta:'; assim os passos
# numerados ('2) ...', '2. ...') nao sao confundidos com o inicio da proxima solucao.
SOLUTION_START_RE = re.compile(r"^\s*(\d+)\s*[.)]\s*(?=$|curta\s*:)(.*)$", re.IGNORECASE)


@dataclass
class ParsedQuestion:
    number: int
    subject: str
    topic: str
    statement: str
    choices: list[str]
    correct_answer: str
    short_solution: str | None  # None so quando o arquivo de solucoes nao foi lido
    step_solution: str | None  # opcional: pode ficar em branco por enquanto
    source: str
    license: str | None


@dataclass
class ParseResult:
    questions: list[ParsedQuestion] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def _key(text: str) -> str:
    """Normaliza rotulos: sem acento, minusculo ('Licença' -> 'licenca')."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return plain.strip().lower()


Block = tuple[dict[str, str], list[str]]  # (cabecalho vigente, linhas do bloco)


def _split_numbered(
    lines: list[str],
    start_re: re.Pattern[str] = NUMBER_RE,
    sequential: bool = True,
    with_headers: bool = False,
) -> dict[int, Block]:
    """Separa o texto em blocos numerados, cada um com o cabecalho vigente.

    Com `with_headers`, linhas `Chave: valor` fora de um bloco formam o cabecalho; uma linha
    `Disciplina:` abre um cabecalho novo (o anterior e descartado). Isso permite tanto um
    cabecalho unico no topo quanto um cabecalho antes de cada questao.
    Com `sequential`, um bloco so comeca quando o numero e o proximo esperado (1, 2, 3...).
    """
    header: dict[str, str] = {}
    blocks: dict[int, Block] = {}
    current: list[str] | None = None
    expected = 1
    for line in lines:
        fm = FIELD_RE.match(line)
        key = _key(fm.group(1)) if fm else ""
        if with_headers and key == "disciplina":
            header, current = {}, None
        m = start_re.match(line)
        number = int(m.group(1)) if m else 0
        if m and (number == expected if sequential else number not in blocks):
            current = [m.group(2)]
            blocks[number] = (dict(header), current)
            expected += 1
        elif current is None:
            if with_headers and fm:
                header[key] = fm.group(2).strip()
        else:
            current.append(line)
    return blocks


def _parse_question_block(
    lines: list[str], header: dict[str, str]
) -> tuple[dict | None, str | None]:
    statement: list[str] = []
    choices: list[tuple[str, list[str]]] = []
    answer_letter = ""
    source, license_ = header.get("origem", ""), header.get("licenca") or None

    for line in lines:
        fm = FIELD_RE.match(line)
        key = _key(fm.group(1)) if fm else ""
        if key == "gabarito":
            answer_letter = fm.group(2).strip().upper()[:1]
        elif key == "origem":
            source = fm.group(2).strip()
        elif key == "licenca":
            license_ = fm.group(2).strip() or None
        elif (cm := CHOICE_RE.match(line)) and (
            cm.group(1).upper() == chr(ord("A") + len(choices))
        ):
            choices.append((cm.group(1).upper(), [cm.group(2).strip()]))
        elif choices:
            choices[-1][1].append(line.strip())
        else:
            statement.append(line.strip())

    text = "\n".join(statement).strip()
    options = [(letter, " ".join(p for p in parts if p).strip()) for letter, parts in choices]
    if not header.get("disciplina"):
        return None, "sem 'Disciplina:' antes da questao"
    if not header.get("assunto"):
        return None, "sem 'Assunto:' antes da questao"
    if not text:
        return None, "enunciado vazio"
    if len(options) < 2:
        return None, "menos de 2 alternativas (use 'A) ...', 'B) ...')"
    if any(not t for _, t in options):
        return None, "alternativa vazia"
    if len({t for _, t in options}) != len(options):
        return None, "alternativas repetidas"
    if not answer_letter:
        return None, "sem 'Gabarito: <letra>'"
    answer = next((t for letter, t in options if letter == answer_letter), None)
    if answer is None:
        return None, f"gabarito '{answer_letter}' nao corresponde a nenhuma alternativa"
    if not source:
        return None, "sem origem (preencha 'Origem:' no cabecalho)"
    return {
        "subject": header["disciplina"],
        "topic": header["assunto"],
        "statement": text,
        "choices": [t for _, t in options],
        "correct_answer": answer,
        "source": source,
        "license": license_,
    }, None


def _parse_solution_block(lines: list[str]) -> tuple[tuple[str, str | None] | None, str | None]:
    short: list[str] = []
    steps: list[str] = []
    target: list[str] | None = None
    for line in lines:
        fm = FIELD_RE.match(line)
        key = _key(fm.group(1)) if fm else ""
        if key == "curta":
            target = short
            short.append(fm.group(2).strip())
        elif key == "passo a passo":
            target = steps
            if fm.group(2).strip():
                steps.append(fm.group(2).strip())
        elif target is not None:
            target.append(line.rstrip())
    short_text = "\n".join(short).strip()
    steps_text = "\n".join(steps).strip()
    if not short_text:
        return None, "solucao sem 'Curta:'"
    return (short_text, steps_text or None), None


def parse_pair(questions_text: str, solutions_text: str | None) -> ParseResult:
    """Valida as questoes e, se houver, as solucoes; devolve as questoes e todos os erros.

    Com `solutions_text=None` so as questoes sao validadas (as solucoes ficam None) e a
    gravacao no banco deve ser recusada ate que as solucoes existam.
    """
    result = ParseResult()
    q_blocks = _split_numbered(questions_text.splitlines(), with_headers=True)
    s_blocks = (
        _split_numbered(solutions_text.splitlines(), SOLUTION_START_RE, sequential=False)
        if solutions_text is not None
        else None
    )
    if not q_blocks:
        result.errors.append("nenhuma questao encontrada (numere como '1.', '2.', ...)")

    for number, (header, lines) in q_blocks.items():
        data, error = _parse_question_block(lines, header)
        if error:
            result.errors.append(f"questao {number}: {error}")
            continue
        assert data is not None
        solution: tuple[str, str | None] | tuple[None, None] = (None, None)
        if s_blocks is not None:
            if number not in s_blocks:
                result.errors.append(f"questao {number}: sem solucao no arquivo de solucoes")
                continue
            parsed, error = _parse_solution_block(s_blocks[number][1])
            if error or parsed is None:
                result.errors.append(f"questao {number}: {error}")
                continue
            solution = parsed
        result.questions.append(
            ParsedQuestion(
                number=number, short_solution=solution[0], step_solution=solution[1], **data
            )
        )

    if s_blocks is not None:
        for number in sorted(set(s_blocks) - set(q_blocks)):
            result.errors.append(f"solucao {number}: nao existe a questao {number}")
    return result
