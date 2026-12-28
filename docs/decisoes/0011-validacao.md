# 0011 — Validação: limites conferidos, segurança e o que continua sem verificação

**Status:** aceita (2026-12-28), Fase 7, na branch `feat/fase-7-validacao`. Medições e detalhes em `docs/validacao/2026-12-fase-7.md`; plano em `docs/superpowers/plans/2026-12-27-fase-7-validacao.md`.

## Contexto
As Fases 1 a 6 deixaram limites anotados e nada tinha sido medido sob carga, revisto como um todo ou rodado em CI. A Fase 7 não acrescenta funcionalidade: fecha limites, mede e registra o que sobra.

## O que continua sem verificação
- **IA:** nenhuma chamada com chave real da Anthropic; `faster-whisper` não foi instalado. Qualidade, tempos, custo e os orçamentos de tokens da geração são suposições.
- **App nativo:** nada rodou em aparelho (upload, câmera, microfone, lembrete, vibração, tela ligada, segundo plano, leitor de tela).
- **CI:** `.github/workflows/ci.yml` nunca rodou (a branch não foi enviada).
- **Métricas de sucesso do produto** (concluir a primeira sessão e voltar em até 7 dias; acerto sem dica em questão inédita de tema antes errado) **não são medidas**: não há instrumentação nem usuários.
- **Migrations com dados:** `upgrade head`, `downgrade base`, `upgrade head` e `check` passaram (head `c5a9e2d17f34`) num banco **vazio**, `estudos_migcheck`. Nada foi ensaiado sobre dados reais.

## Decisões
| Decisão | Por quê | Custo se estiver errada |
| --- | --- | --- |
| Login também conta falhas por e-mail: 20 em 15 min, de qualquer IP | conter força bruta vinda de muitos IPs | quem erra de propósito trava a conta de outra pessoa por até 15 min, **mesmo com a senha certa**, e pode repetir. Alternativa, se isso ocorrer: chave e-mail + IP mais um teto global |
| Feed e consulta de perfil: 60/min por usuário, em memória | o limite por IP não separa contas | zera ao reiniciar e multiplica por processo |
| `client_id` opcional em `POST /posts` e no Tutor | repetir depois de falha de rede não duplica nem cobra de novo | o corpo repetido não é comparado; os demais POSTs seguem sem chave |
| O worker apaga arquivo sem uso com mais de 24 h | órfãos travavam o teto de 20 e enchiam o disco | **a primeira execução num banco com registros de arquivo apaga todo o acúmulo antigo, sem simulação prévia**; rascunho com mais de 24 h perde o anexo |
| `multipart/*` sem token leva 401 antes de o corpo ser lido | upload anônimo ocupava disco | o uvicorn ainda recebe e descarta o corpo (não poupa banda); ver requisitos de proxy abaixo |
| Sair ou expirar a sessão limpa o que é da conta no aparelho | nada pode passar para a próxima conta | sessões de estudo não enviadas e áudio de aula **são descartados sem aviso**, mesmo que a mesma conta volte |
| Feed "Seguindo" com dois planos de consulta | nenhum índice resolvia os dois extremos | duas consultas a manter iguais (há teste de equivalência) |
| Feed fora da meta com 1 processo não mudou o código | o gargalo é CPU do Python | produção precisa de vários processos, e os limites em memória multiplicam |

**Requisitos de proxy** que saem do 401 antecipado: falar HTTP/1.1 com keep-alive com a API e repetir o teto de corpo. O uvicorn fecha a conexão se o cliente ficar mais de 5 s sem mandar nada depois de a resposta ter saído; o app pode então ver erro de rede em vez do 401 e não renovar o token. Não conferido em aparelho nem atrás de proxy.

## Segurança

Revisão do diff `master...HEAD` (autenticação, autorização e visibilidade, upload e exclusão de arquivo, cota e idempotência, limites de taxa, sessão no app, scripts e CI), feita pelo próprio implementador, sem segundo revisor nesta etapa. **Nenhum achado alto ou crítico.**

| Severidade | Achado | Decisão |
| --- | --- | --- |
| Média | Bloqueio de login por e-mail permite travar a conta alheia | aceito (tabela acima) |
| Média | `POST /auth/register` responde 409 para e-mail já cadastrado: dá para descobrir quem tem conta, apesar de o login não revelar | aceito; o limite é só o do IP (10/min). Fechar exige confirmação por e-mail, que não existe |
| Baixa | Corpo que não é multipart, e multipart com token válido de conta inexistente, são lidos antes do 401 | aceito; proxy e limite de taxa são a defesa |
| Baixa | `/profiles/{username}/posts`, `/followers` e `/following` revelam se o `username` existe e não têm limite por conta | adiado |
| Baixa | Limites de taxa em memória, teto de 10 mil chaves (10 mil e-mails errados em 15 min descartam os contadores antigos) | aceito até haver mais de uma instância (ADR 0001) |
| Baixa | Ações do CI fixadas por tag, não por SHA (o job só tem `contents: read` e nenhum segredo) | aceito |

### Dependências
- **API:** `uvx pip-audit` sobre `uv export --locked --all-extras`: nenhuma vulnerabilidade conhecida.
- **App:** `npm audit --omit=dev`: 25 (23 moderadas, 2 altas). As altas são `css-select` e `domutils` (negação de serviço), que vêm de `react-native-svg` e só são usadas por `react-native-svg/css`, que o app **não importa** (só `Svg` e `Circle`, sem SVG ou CSS de terceiros). As moderadas são ferramentas de teste e de build (`jest`, `glob`, `minimatch`, `@expo/fingerprint`) e os pacotes que dependem delas. **Nada foi atualizado:** a correção oferecida é trocar de versão maior (Expo 52) ou não existe. Rever na próxima atualização do Expo.

## Limites conferidos

### Resolvidos
- Upload multipart sem login lido antes do 401 (ADR 0010).
- `DELETE /ai/data` devolvendo a reserva de um chat em andamento (ADR 0010).
- Apagar material apagando arquivo usado em outro lugar (ADRs 0006 e 0008).
- Sem limite por conta; `GET /feed` e `GET /profiles/{username}` sem limite (ADRs 0001 e 0008).
- Reenvio duplicando post ou mensagem do Tutor (ADRs 0008 e 0010).
- Arquivos órfãos sem varredura (ADRs 0006 e 0008).
- Orçamento de tokens da geração desalinhado com o esquema, nos documentos (ADR 0010; não medido com modelo real).
- App: estado em memória passando entre contas, renovação em voo regravando tokens, releituras em segundo plano e áudio enviado com token vencido (ADR 0010).
- Consultas acima de 100 ms e varreduras de tabela grande, com três exceções aceitas.

### Aceitos
- Feed com p95 de cerca de 1,1 s com 1 processo (meta 500 ms), 356 ms com 4. WebSocket dentro da meta (200 clientes), com a releitura da lista perto do limite de 2 s.
- Busca de usuários com 2 letras ou termo comum e a varredura de arquivos leem a tabela inteira.
- Busca de posts com 2 letras e de questões perto de 100 ms no volume medido; "Seguindo" passa de 100 ms no pior caso perto de 8 mil fontes.
- Bytes sem linha em `files` não são varridos.

### Adiados (antes de abrir a usuários reais)
- As pendências dos ADRs 0005, 0008, 0009 e 0010: moderação humana, consentimento parental e de gravação de terceiros, verificação de idade, termos de uso, convite de menor por adulto, retenção de mensagens, limite em `/ws`, notificações, S3, cotas e preço.
- Idade calculada com o fuso do servidor (`users/policy.py`, `users/schemas.py`, `profiles/service.py`): a virada dos 18 anos pode deslocar um dia.
- Idempotência na geração, gravação, conversa e comentários.
- `ON DELETE RESTRICT` nas FKs para `files.id`; a varredura não tem teto por execução.

## Pendências
- **Enviar a branch** (com autorização) e conferir a primeira execução do CI.
- **Banco de desenvolvimento `estudos`:** não tem arquivo registrado, está no schema anterior à Fase 6 e **não tem a tabela `alembic_version`**. Ele precisa chegar a `alembic upgrade head` antes de rodar esta branch, mas o comando direto tentaria criar tabelas que já existem. Fazer backup e marcar antes a revisão que o schema realmente tem (`alembic stamp`, conferindo), ou recriar o banco. Não foi alterado nesta fase.
- **Produção:** rodar a API com vários processos (até 64 de 100 conexões com 4) e um só worker; antes do primeiro worker sobre dados existentes, listar o que a varredura apagaria.
- **Verificação manual:** chave real (Tutor, geração e resumo, custo anotado), transcrição real (tempo de um áudio de 5 min) e um Android ou iPhone com *development build*.
