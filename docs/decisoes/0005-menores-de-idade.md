# 0005 — Perfil restrito para menores de 18 anos

**Status:** aceita (2026-12-21); consentimento parental pendente

## Contexto
O público tem de 12 a 25 anos. A LGPD (art. 14) exige cuidado especial com dados de crianças e adolescentes, e uma rede social com menores precisa de privacidade restritiva desde o início.

## Decisão
- É **menor restrito** quem tem menos de 18 anos completos **ou não informou a data de nascimento** (`users/policy.py::is_restricted_minor`). Sem data, vale o mais protetor.
- Todo perfil começa `private`. O menor restrito não pode torná-lo `followers` nem `public` (403), e se a data de nascimento mudar para menor (ou for apagada) o perfil volta a `private`.
- **Aplicado na Fase 4 (Rede, ADR 0008):** o menor restrito só lê o que é público, apoia, salva, denuncia, bloqueia e responde questões. Não publica, não comenta, não segue, não é seguido, não aparece na busca e não tem foto de perfil (403 ao definir). Se a data mudar para menor (ou for apagada), `PATCH /me` volta o perfil a `private`, limpa a foto e apaga os seguimentos nos dois sentidos; os posts já publicados somem para os outros porque a audiência é calculada na leitura. As regras vivem em `profiles/policy.py` e `users/policy.py`, com testes por faixa etária e teste de paridade com o SQL da visibilidade.
- **Fica para a Fase 5 (Comunidades):** só comunidades privadas por convite para o menor, interação entre menores e qualquer mensagem direta (que continua não existindo).
- Aprender, Você e IA funcionam para todos.

## Consequências
- **Limite que o código não resolve:** a data de nascimento é autodeclarada, então um menor pode informar outra data. Verificação real de idade e o fluxo de **consentimento dos responsáveis** são pendências jurídicas e de produto, e precisam estar resolvidos antes de abrir a Rede para usuários reais.
