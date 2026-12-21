# 0005 — Perfil restrito para menores de 18 anos

**Status:** aceita (2026-12-21); consentimento parental pendente

## Contexto
O público tem de 12 a 25 anos. A LGPD (art. 14) exige cuidado especial com dados de crianças e adolescentes, e uma rede social com menores precisa de privacidade restritiva desde o início.

## Decisão
- É **menor restrito** quem tem menos de 18 anos completos **ou não informou a data de nascimento** (`users/policy.py::is_restricted_minor`). Sem data, vale o mais protetor.
- Todo perfil começa `private`. O menor restrito não pode torná-lo `followers` nem `public` (403), e se a data de nascimento mudar para menor (ou for apagada) o perfil volta a `private`.
- Nas fases da Rede e das Comunidades, o menor restrito não terá mensagem direta, só entra em comunidades privadas por convite e não publica fotos. Essas regras serão aplicadas no `service`, com testes por faixa etária.
- Aprender, Você e IA funcionam para todos.

## Consequências
- **Limite que o código não resolve:** a data de nascimento é autodeclarada, então um menor pode informar outra data. Verificação real de idade e o fluxo de **consentimento dos responsáveis** são pendências jurídicas e de produto, e precisam estar resolvidos antes de abrir a Rede para usuários reais.
