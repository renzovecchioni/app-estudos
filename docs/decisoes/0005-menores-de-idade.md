# 0005 — Perfil restrito para menores de 18 anos

**Status:** aceita (2026-12-21); consentimento parental pendente

## Contexto
O público tem de 12 a 25 anos. A LGPD (art. 14) exige cuidado especial com dados de crianças e adolescentes, e uma rede social com menores precisa de privacidade restritiva desde o início.

## Decisão
- É **menor restrito** quem tem menos de 18 anos completos **ou não informou a data de nascimento** (`users/policy.py::is_restricted_minor`). Sem data, vale o mais protetor.
- Todo perfil começa `private`. O menor restrito não pode torná-lo `followers` nem `public` (403), e se a data de nascimento mudar para menor (ou for apagada) o perfil volta a `private`.
- **Aplicado na Fase 4 (Rede, ADR 0008):** o menor restrito só lê o que é público, apoia, salva, denuncia, bloqueia e responde questões. Não publica, não comenta, não segue, não é seguido, não aparece na busca e não tem foto de perfil (403 ao definir). Se a data mudar para menor (ou for apagada), `PATCH /me` volta o perfil a `private`, limpa a foto e apaga os seguimentos nos dois sentidos; os posts já publicados somem para os outros porque a audiência é calculada na leitura. As regras vivem em `profiles/policy.py` e `users/policy.py`, com testes por faixa etária e teste de paridade com o SQL da visibilidade.
- **Aplicado na Fase 5 (Comunidades, ADR 0009):** o menor restrito só vê e entra em comunidade **privada, por convite** que ele mesmo aceita; também pode criar uma privada e convidar por `username`. Nunca descobre, busca, pede nem entra em pública. Nos canais envia texto, PDF, reação, resposta e questão do catálogo, mas **não imagem**. Se a data mudar para menor (ou for apagada), `PATCH /me` também o tira de todas as comunidades públicas, passa a administração adiante quando ele era o último admin, e as mensagens dele nelas somem para os outros. As regras vivem em `communities/policy.py`, com teste de paridade com o SQL.
- **Aplicado na Fase 6 (IA, ADR 0010):** o menor restrito usa Tutor (com foto), Criar materiais e Gravar aula. O que ele envia vai ao provedor externo mediante o aceite dos termos de IA **dado por ele mesmo**. O histórico de erros nunca entra no contexto dele, e ele não publica resposta da IA na Rede. Gravar aula por menor está em um único ponto (`ai/policy.py::can_record_lesson`) caso a decisão jurídica mude. Consentimento dos responsáveis para isso continua pendente.
- Mensagem direta continua não existindo.
- Aprender, Você e IA funcionam para todos.

## Consequências
- **Risco aberto: um adulto pode convidar um menor por `username`** para uma comunidade privada, e lá os dois conversam sem filtro de idade. O aceite é explícito e há bloqueio e denúncia, mas isso não substitui consentimento dos responsáveis nem verificação de idade. Precisa de decisão jurídica e de produto antes de usuários reais.
- **Limite que o código não resolve:** a data de nascimento é autodeclarada, então um menor pode informar outra data. Verificação real de idade e o fluxo de **consentimento dos responsáveis** são pendências jurídicas e de produto, e precisam estar resolvidos antes de abrir a Rede e as Comunidades para usuários reais.
