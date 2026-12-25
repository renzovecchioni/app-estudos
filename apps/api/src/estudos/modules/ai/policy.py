"""Regras de idade da IA em um so lugar: rotas e tarefas futuras importam daqui.

ADR 0005: a IA funciona para todos, inclusive para o menor restrito (menor de 18 ou sem data de
nascimento). O que muda para ele e o que a IA pode LER sobre ele.
"""

from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor


def can_use_history(user: User) -> bool:
    """`use_history` (erros e assuntos do aluno no contexto do Tutor) so liga para adulto."""
    return not is_restricted_minor(user.birth_date)


def can_record_lesson(user: User) -> bool:
    """Hoje todos podem gravar aula (a gravacao exige o aceite proprio do usuario).

    Ponto unico de troca: se a decisao juridica pendente do ADR 0005 (consentimento dos
    responsaveis, gravar voz de terceiros, menor gravando) pedir uma restricao, e so mudar esta
    linha para `return not is_restricted_minor(user.birth_date)`.
    """
    return True
