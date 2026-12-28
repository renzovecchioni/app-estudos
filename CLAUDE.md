# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# ESTADO ATUAL DO REPOSITÓRIO

- Fase: a v1 (ciclo erro → tentativa → revisão → Hoje) está pronta e a **Fase 1 (Fundação)** (5 abas, tema claro/escuro, perfil, storage, rate limiting) e a **Fase 2 (Aprender)** (matérias do aluno, dashboard com gráficos, questões por escopo, conteúdo próprio, cronômetro de estudo, biblioteca com PDF e imagens) foram implementadas, e a **Fase 3 (Produtividade)** (perfil editável, várias provas, meta diária, sequência de dias com calendário, estatísticas consolidadas, lembrete diário, modo foco com Pomodoro e retomada da sessão) também, e a **Fase 4 (Rede)** (perfil público, seguir, bloquear, posts de sete tipos, feed, comentários, apoio, salvar, denunciar e busca) idem, e a **Fase 5 (Comunidades)** (comunidades públicas e privadas, papéis, convites, canais com mensagens ao vivo, reações, menções, denúncia de mensagem e vínculo com a Rede) também, e a **Fase 6 (IA)** (Tutor, criação de materiais, gravação de aula, consentimento, cotas e worker) foi implementada na branch `feat/fase-6-ia`, **sem verificação com chave real da Anthropic, sem `faster-whisper` e sem aparelho**. A **Fase 7 (Validação)** (limites fechados, limite por conta, idempotência em posts e no Tutor, varredura de arquivos sem uso, carga, índices, acessibilidade, revisão de segurança e CI) está feita na branch `feat/fase-7-validacao`, **ainda não integrada à `master` nem enviada: o CI nunca rodou**. IA e app nativo continuam não verificados e as métricas de sucesso do produto não são medidas. Próximo: verificação manual (chave real, Whisper, aparelho) e as pendências do ADR 0011. Plano geral em `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (fases, banco, limitações) e mini-planos em `docs/superpowers/plans/2026-12-21-fase-1-fundacao.md`, `docs/superpowers/plans/2026-12-21-fase-2-aprender.md`, `docs/superpowers/plans/2026-12-21-fase-3-produtividade.md`, `docs/superpowers/plans/2026-12-21-fase-4-rede.md`, `docs/superpowers/plans/2026-12-21-fase-5-comunidades.md`, `docs/superpowers/plans/2026-12-24-fase-6-ia.md` e `docs/superpowers/plans/2026-12-27-fase-7-validacao.md`. Ordem aprovada: Fundação → Aprender → Produtividade → Rede → Comunidades → IA → Validação. Decisões arquiteturais em `docs/decisoes/`. O app (`apps/mobile`) ainda não tem build de loja.
- Este arquivo é a única fonte de verdade do produto. Mantenha-o atualizado quando uma decisão for tomada (mova itens de "Decisões em aberto" para uma seção de decisões tomadas).
- Idioma: o usuário escreve em português (pt-BR); responda no mesmo idioma.

# STACK E ESTRUTURA (decisões tomadas)

- Plataforma: **mobile-first** com React Native + Expo (TypeScript, Expo Router) para iOS e Android; web é secundário. Bloqueio de apps/notificações exige módulos nativos (iOS: Family Controls) e *development build*; fora da v1.
- API: FastAPI + SQLAlchemy 2 async + asyncpg + Alembic, Python **3.12** fixado (uv). Postgres puro; **auth próprio** (argon2id, JWT de acesso 15 min, refresh token rotativo com detecção de reuso). Sem Supabase. pgvector só na fase de IA.
- Monorepo: `apps/api` (backend), `apps/mobile` (Expo SDK 58, Expo Router, TanStack Query), `infra/` (docker-compose do Postgres), `docs/`.
- Backend modular em `apps/api/src/estudos/modules/<contexto>/` (models, schemas, service, router); núcleo em `core/`. Lógica pura e testada: `reviews/scheduler.py` (Leitner 1/3/7/14 dias) e `today/allocation.py` (25/50/25 minutos).
- Modelo: `subjects` com `owner_id` NULL = catálogo compartilhado (usuário também cria as próprias); `enrollments` guarda os minutos diários por usuário/disciplina (as provas ficam em `exams`, ADR 0007). Tentativas e caderno de erros são sempre filtrados por `user_id`.
- Perfil e privacidade: `users` tem `username` (minúsculo, único), `display_name`, `bio`, `timezone` (padrão `America/Sao_Paulo`) e `profile_visibility` (padrão `private`). `users/policy.py::is_restricted_minor`: menor de 18 **ou sem data de nascimento** é "menor restrito" e nunca fica com perfil não privado (ADR 0005).
- Aprender (backend `modules/learn`, `study`, `materials`, `files`): definições de **todas as métricas** (tentativas, progresso, 1ª tentativa, período e fuso), regras de sessão de estudo, upload e limites conhecidos estão no **ADR 0006** (`docs/decisoes/0006-aprender-metricas-e-biblioteca.md`). Regras que o código garante: arquivo só por assinatura dos bytes e até 10 MiB; link de arquivo expira em 5 min; material e arquivo são sempre filtrados por `user_id`; o worker apaga o arquivo sem uso com mais de 24 h (`files/service.py::sweep_unused_files`), então FK nova para `files.id` entra em `in_use()` e o caminho que a grava trava o arquivo antes; matéria própria nunca lista questões do catálogo.
- Produtividade (backend `modules/settings`, `exams`, `activity`, `study`, `learn`): dia ativo (≥ 5 min de estudo ou ≥ 5 questões, no fuso do usuário, gravado na escrita em `activity_days`), sequência, meta diária global, provas (`exams` é a fonte única; `enrollments.exam_date` aposentada), cumprimento da meta e regras do foco estão no **ADR 0007** (`docs/decisoes/0007-produtividade-sequencia-metas-e-foco.md`). A atividade é sempre registrada; a sequência só aparece na tela com `streak_enabled`. Lembrete e vibração dependem de aparelho real e **não foram verificados** fora da web.
- Rede (backend `modules/profiles`, `social`, `moderation`; núcleo `core/pagination.py`, `core/text.py`, `core/imagemeta.py`): a regra de quem vê um post tem **uma só definição** em duas formas que precisam concordar (`profiles/policy.py::can_view_post` e o SQL `social/visibility.py::visible_posts`, com teste de paridade em `tests/test_visibility_parity.py`); toda rota que lê post, comentário ou arquivo passa por ela, o que não pode ver responde **404** (nunca 403) e uma rota nova entra nas matrizes `tests/post_routes.py`/`comment_routes.py`. Menor restrito só lê o público, apoia, salva, denuncia, bloqueia e responde questão (não publica, comenta nem segue); o comentário antigo de quem virou menor restrito só o próprio autor lê (`comments.py::_readable`); a conquista é calculada no servidor; repetir `POST /posts` com o mesmo `client_id` devolve o post já criado; a questão de post não entra em estatística nem sequência; imagens perdem EXIF/GPS no upload e arquivo de post é legível por quem vê o post. Denúncia: 3 denunciantes distintos ocultam post, comentário ou mensagem de canal e o operador usa `.venv/bin/python scripts/reports.py list|hide|restore|dismiss`. Definições, decisões e **limites conhecidos** (brigading, arquivos órfãos, PDF com metadados, busca) no **ADR 0008** (`docs/decisoes/0008-rede-visibilidade-denuncias-e-moderacao.md`). **Pendência antes de abrir a Rede a usuários reais:** não há painel nem responsável por moderar as denúncias, e faltam consentimento parental, verificação de idade, termos de uso e S3.
- Comunidades (backend `modules/communities`: `policy` regras puras, `visibility` SQL, `service`, `members`, `invitations`, `channels`, `messages`, `reactions`, `library`, `events`, `ws`; tempo real em `core/realtime.py`): como na Rede, a leitura tem **uma só definição** em função pura e em SQL, com testes de paridade para comunidade, canal e mensagem. O que não se pode ver responde **404**, 403 só quando falta papel ou participação, e rota nova entra nas matrizes `tests/community_routes.py`, `channel_routes.py` ou `message_routes.py`. Regras que o código garante: papel só vale em vínculo ativo; sempre há um admin; a visibilidade da comunidade não muda; menor restrito só em privada (entra por convite ou cria a própria), sem imagem, e sai das públicas ao virar menor; convites pendentes são listados para quem pode convidar e revogáveis por quem convidou ou por admin, e os de quem perdeu o papel não contam no teto de 100; banir tira os posts da pessoa do conteúdo da comunidade (selo, feed e bônus) sem mudar quem os lê; o `NOTIFY` sai na transação da escrita, leva só ids e a leitura é reconferida a cada entrega; as escritas seguem a ordem de travas do topo de `members.py`; todo lugar que referencia `files.id` trava o arquivo e entra em `files/service.py::in_use`. `community_id` no post é rótulo, não audiência. Definições, decisões e **limites conhecidos** no **ADR 0009** (`docs/decisoes/0009-comunidades-papeis-canais-e-tempo-real.md`); protocolo do WebSocket no ADR 0002. **Pendências antes de abrir a usuários reais**, além das da Rede: decidir se adulto pode convidar menor por `username`, política de retenção de mensagens, limite de taxa em `/ws`, *timeouts* de WebSocket no proxy e notificações push.
- IA (backend `modules/ai`, fila `core/jobs.py`, processo `worker.py`): definições, decisões e **limites conhecidos** no **ADR 0010** (`docs/decisoes/0010-ia-provedores-cotas-privacidade-e-gravacao.md`); operação em `docs/ia-operacao.md`. Regras que o código garante: sem chave a IA responde 503 e nunca simula (o `echo` é marcado como teste); sem consentimento ativo, 403 `consent_required` (apagar tudo, `DELETE /ai/data`, não exige); menor restrito usa a IA, mas o histórico de erros nunca entra no contexto dele; cota reservada antes da chamada, que acontece sem transação nem conexão; repetir o envio ao Tutor com o mesmo `client_id` devolve a troca gravada, ou 409 `in_progress`, sem nova cobrança; o que é de outro usuário responde 404; conteúdo nunca vai para log; o servidor não acrescenta ao prompt dados de terceiros nem de perfil por conta própria, mas o aluno pode enviar ao provedor texto de outra pessoa (questão de post via "Perguntar ao Tutor", o que colar ou copiar para a biblioteca), e o texto do aceite diz isso (mudar o texto exige `CONSENT_VERSION` nova, e `consent.is_active` só aceita a versão atual); gabarito só nos modos `explain` e `steps`; o áudio nunca vai ao provedor e só o dono o lê; anexo do Tutor e áudio entram em `files/service.py::in_use`; material de IA leva o selo, nunca vira `questions` e não conta em estatística, revisão ou sequência; handlers do worker são idempotentes; rota nova de IA entra em `tests/ai_routes.py`. A futura exclusão de conta deve chamar `delete_all_ai_data` antes da cascata. Validação e segurança: **ADR 0011** (`docs/decisoes/0011-validacao.md`), medições em `docs/validacao/2026-12-fase-7.md`, scripts de carga e `EXPLAIN` em `apps/api/scripts/` (só em banco terminado em `_load`). **Pendências antes de abrir a usuários reais:** testar com chave real e medir o Whisper; decidir cotas, preço e custo máximo; consentimento para gravar terceiros e de responsáveis; conferir o upload em aparelho real; chave de idempotência na geração e na gravação (o Tutor e `POST /posts` já têm); moderação da saída; S3; mais de um worker.
- Infra do backend: `core/storage.py` (interface `Storage` + `LocalDiskStorage` em `.storage/`; tabela `files` só com metadados; S3 pendente) e `core/ratelimit.py` (janela deslizante em memória por IP em login, cadastro e refresh e também nas rotas de estudo, upload e da Rede: posts, comentários, denúncia, seguir, busca, resposta de questão e salvar; e das Comunidades: criar, entrar, convidar, mensagem e reação; requisitos de deploy no ADR 0001). Há também limite **por conta**: 20 senhas erradas em 15 min travam o e-mail (inclusive para a senha certa) e `GET /feed` e `GET /profiles/{username}` têm 60/min por usuário (`user_rate_limit`, `FailureLimit`). `multipart/*` sem token leva 401 antes de o corpo ser lido (`core/bodylimit.py`). `SessionDep` (`core/deps.py`) usa `scope="function"`: o commit roda antes de a resposta sair, e dependência nova com `yield` que escreve no banco deve fazer o mesmo (ADR 0008).
- Mobile: abas **Rede · Comunidades · Aprender · IA · Você** (`src/app/(tabs)/<aba>/`, uma pilha por aba via `ui/TabStack`). IA = hub (`ia/index`) com **Tutor** (`ia/tutor`, conversas, modos, anexos, salvar e publicar), **Criar materiais** (`ia/criar`, pedido, rascunho editável e salvar) e **Gravar aula** (`ia/gravar`, preparo, gravando, lista e revisão com transcrição), além de `ia/preferencias` e `ia/privacidade` (consentimento, uso do histórico, cotas e apagar dados); componentes e lógica em `features/ia/`, hooks em `src/api/ai.ts`. Há atalhos para a IA em Aprender, Rede, Comunidades e na sessão. Todo envio de arquivo (`useUploadFile` e o áudio) usa `XMLHttpRequest` (`api/client.ts::uploadWithProgress`): o `fetch` do Expo recusa a parte `{uri}` do `FormData` no aparelho; nunca envie arquivo por `api()`. Comunidades = lista das minhas com aviso de convites e botão **+** (`comunidades/index`, `nova`, `convites`), `comunidades/descobrir` (só para quem participa da Rede), `comunidades/[id]` (detalhe, canais, entrar ou sair), `[id]/membros`, `[id]/canal/[channelId]` (mensagens ao vivo, anexos, questão, menções, reações, salvar e denunciar) e `[id]/configurar` (administração por papel); componentes em `features/comunidades/` (`permissions.ts` espelha `policy.py`), hooks em `src/api/communities.ts` e tempo real em `src/api/realtime.ts` (WebSocket, com polling de 10 s como reserva; ao vivo relê a cada 45 s com prazo de 10 s para notar conexão morta, e reconecta ao voltar ao primeiro plano ou à rede). Telas que mostram o que outros mudam usam `lib/useRefetchOnFocus`. Quem abre uma tela de **outra aba** passa `{ withAnchor: true }` no `push`, e o `_layout` da aba de destino exporta `unstable_settings.initialRouteName`; sem os dois a aba fica presa nessa tela. Exceção: `sessao` fica fora das abas (pilha raiz) e abre o Tutor **sem** `withAnchor` (`AskTutorButton` com `returnHere`), para Voltar retornar à sessão; por isso as abas usam `backBehavior="history"` (o padrão poria a Rede embaixo de qualquer aba). Na Rede, o `Composer` escolhe uma comunidade (`CommunityPicker`), o post mostra o selo (`CommunityBadge`) e a busca tem comunidades. Rede = feed com abas **Para você** e **Seguindo** (`rede/index`, `features/rede/PostList|PostCard`), botão **+** (`rede/novo`: `Composer` com anexos, questão e conquista), `rede/salvos`, `rede/post/[id]` (comentários em `CommentsSection`, apoio e salvar em `PostActions`, `SaveToSubjectSheet`, denúncia e bloqueio em `PostMenu`/`ReportForm`/`BlockPanel`, também em cada comentário), `rede/perfil/[username]` (`ProfileHead`, `FollowButton`), `rede/pedidos` (pedidos de seguir), `rede/busca` (usuários, posts, matérias, assuntos e questões) e `voce/bloqueados`; os hooks estão em `src/api/social.ts` e os tipos em `src/api/types.ts`, e `features/rede/RestrictedBanner` + `lib/participation.ts` explicam por que menor ou sem `username` não publica. Aprender = cartões das **matérias matriculadas** (progresso, horas, acerto), botão **+** (`aprender/adicionar`: busca por nome ou assunto sem acento, catálogo e **Outros** para criar matéria própria), Caderno de erros e o dashboard `aprender/[subjectId]` com três abas: **Visão geral** (`features/aprender/OverviewSection`, gráficos de `ui/BarChart|DonutChart|BarList`, período semana/mês/tudo), **Questões** (`QuestionsSection`: escopos novas/erradas/salvas/todas, filtro por assunto, histórico, salvar; `OwnContent` cria assuntos e questões em matéria própria) e **Materiais** (`MaterialsSection`: notas, links, flashcards, PDF e imagem, busca, remoção em dois toques). "Começar estudo" (aba Aprender, dashboard e Hoje) abre `aprender/foco` (matéria, método Livre/Pomodoro 25-5/Personalizado, meta) e depois `aprender/[subjectId]/estudar`, o cronômetro que grava as horas (`POST /study-sessions`, idempotente por `client_id`); a lógica pura está em `lib/focus.ts`. Durante a sessão a tela fica ligada, as notificações do app são silenciadas, as saídas do app contam como interrupções, e o estado é guardado (`lib/activeSession.ts`) para retomar pelo `ResumeBanner` da aba Aprender; sessões sem rede entram na fila `lib/pendingSessions.ts`. **O app não bloqueia outros aplicativos** (ver `docs/modo-foco-nativo.md`). Você = perfil (`features/voce/ProfileHeader`, `voce/editar-perfil`) + Hoje (`features/hoje/HojeSection`) + meta e sequência (`GoalCard`, `StreakCard`, `voce/sequencia` com calendário) + atalhos para Provas (`voce/provas`), Estatísticas (`voce/estatisticas`: `GlobalOverviewSection` + `DesempenhoSection`) e Configurações (`voce/configuracoes`: meta, sequência opt-in, lembrete, fuso) + Sair. A rota `/` redireciona para `/voce`.
- Tema: `ui/theme.tsx` (`ThemeProvider`, `useTheme`, `useThemedStyles`), claro e escuro seguindo o sistema. Texto sobre cartão pastel usa sempre `onPastel`/`onPastelMuted` (escuro nos dois temas); `danger` é o texto de erro. Contraste ≥ 4,5:1 é testado em `__tests__/theme.test.tsx`. `ui/tokens.ts` guarda só espaço, raio, toque e fontes. Componentes base: `Text`, `EmptyState`, `Button`, `Card`, `Chip`, `Field`, `ProgressRing`, `ChoiceRow`.
- Regra: erro cria entrada no caderno e reinicia a revisão do assunto; acerto com dica reinicia a revisão sem criar erro; acerto sem dica sobe de estágio.

## Comandos (rodar em `apps/api`)

- Instalar: `uv sync`. Testes: `uv run pytest`. Lint/format: `uv run ruff check .` e `uv run ruff format .`.
- Migrations: `uv run alembic upgrade head` / `uv run alembic revision --autogenerate -m "msg"`. Confira o resultado (constraints sem nome precisam de nome para o `downgrade` funcionar) e rode `uv run alembic check` depois de subir: deve dizer "No new upgrade operations detected".
- Seed (questões autorais): `.venv/bin/python scripts/seed.py`. Neste ambiente `uv run python ...` falha com exit 120; use `.venv/bin/python`.
- Importar questões de `.txt`: `.venv/bin/python scripts/import_questions.py <arquivo|pasta> [--solucoes <arq>] [--dry-run]`. Pasta = pares `<nome>.questoes.txt` + `<nome>.solucoes.txt`. O cabeçalho (`Disciplina/Assunto/Origem/Licenca`) vale para o arquivo todo ou se repete antes de cada questão. A solução curta é obrigatória para gravar; o passo a passo é opcional (`questions.step_solution` é nulo até ser escrito; o `--dry-run` valida só as questões). Arquivo com qualquer erro não é importado; formato em `src/estudos/modules/questions/importer.py`. Falta obter autorização das bancas para usar questões originais (ver README).
- Servidor: `.venv/bin/uvicorn estudos.main:app --reload` (docs em `/docs`).
- Worker (geração, transcrição, resumo, retenção da IA e varredura de arquivos sem uso): `.venv/bin/python -m estudos.worker`, um só, no mesmo diretório e `.env` da API. Sem ele os pedidos ficam na fila e a retenção não roda.
- IA: `ANTHROPIC_API_KEY` no `.env`; sem chave, para desenvolvimento, `AI_PROVIDER=echo` (saídas marcadas como teste). Transcrição real: `uv sync --extra transcription`.
- Moderar denúncias: `.venv/bin/python scripts/reports.py list [--open]`, `hide post|comment|message <id>`, `restore post|comment|message <id>`, `dismiss <report_id>` (ADR 0008).
- Tempo real: WebSocket em `/ws`, no mesmo servidor; contrato, códigos de fechamento e requisitos de proxy no ADR 0002.
- Banco de teste: a suíte **apaga o schema** do banco que usa e recusa qualquer um cujo nome não termine em `_test` (`tests/dbguard.py`). Nunca aponte `TEST_DATABASE_URL` para o banco de dev (uma execução assim já o apagou) e nunca rode dois `pytest` ao mesmo tempo.
- Config: copie `.env.example` para `.env` (o `.env` não é versionado; `JWT_SECRET` é obrigatório).
- Banco de dev: o Docker exige o grupo `docker`; sem ele, há um cluster local em `.devdb/` (ignorado pelo git), porta **5434**, bancos `estudos` e `estudos_test`. Subir: `/usr/lib/postgresql/18/bin/pg_ctl -D .devdb/data -o "-p 5434 -k /tmp -c listen_addresses=127.0.0.1" -l .devdb/pg.log start`. Alternativa: `docker compose -f infra/docker-compose.yml up -d` (porta 5433; ajuste `DATABASE_URL`).

## Comandos do app (rodar em `apps/mobile`)

- Instalar: `npm install`. Testes: `npx jest`. Tipos: `npx tsc --noEmit`.
- Rodar: `npx expo start` (`w` abre a web; Expo Go no celular). `EXPO_PUBLIC_API_URL` aponta para a API (padrão `http://localhost:8000`; no celular use o IP da máquina).
- Depois de editar, reinicie o Metro se ele foi iniciado com `CI=1` (sem file watching serve código antigo).
- Na web os tokens ficam só em memória: recarregar a página desloga. No celular ficam no `expo-secure-store`.
- Design e plano da v1: `docs/superpowers/specs/2026-12-20-interface-mobile-design.md` e `docs/superpowers/plans/2026-12-20-interface-mobile.md`. A evolução para plataforma está em `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md`.
- Dependências da Fase 3: `expo-notifications` (lembrete), `expo-keep-awake` (tela ligada no foco) e `@react-native-async-storage/async-storage` (snapshot da sessão e fila). No Jest, `apps/mobile/__mocks__/` substitui os módulos nativos `expo-notifications` e `async-storage`; `expo-keep-awake` e `@/lib/reminders` são mockados por teste. `.expo/types/router.d.ts` é gerado pelo servidor do Expo: depois de criar uma rota, espere alguns segundos antes do `tsc`.
- Dependências da Fase 6: `expo-audio` e `expo-file-system`; câmera, microfone (`app.json`) e esses módulos exigem novo *development build*. No Jest, `__mocks__/` também substitui os dois.
- Ao usar `npx jest` pela primeira vez com cache frio, algumas suítes podem falhar por tempo; rode de novo antes de investigar.
- "Ver passo a passo" só aparece quando `step_solution` não é nulo. Não há botão de dica na v1 (`hint_used` é sempre `false`). Sequência de dias e lembretes voltaram na Fase 3, agora com backend (ADR 0007).

# EXTENSÃO CLAUDE CODE (skills e agentes)

- Agentes de projeto: `.claude/agents/<nome>.md`
- Skills de projeto: `.claude/skills/<nome>/SKILL.md`
- Os papéis da equipe multidisciplinar abaixo (PM, arquiteto, dev, UX, IA, banco de dados, segurança, monetização) são candidatos naturais a subagentes, mas ainda não foram criados.

# DECISÕES EM ABERTO (identificadas na análise do briefing)

Pontos ausentes ou contraditórios que devem ser resolvidos antes de implementar:

1. **Escopo vs. MVP**: a descrição quer "o maior app de estudos" com rede social, IA, gravação de aulas, canais de professores, ranking e bloqueio de apps. A seção Benchmarking sugere como prioridade da v1 o ciclo erro → tentativa → trecho da aula → nova questão → reteste. É preciso confirmar esse recorte e o que fica para depois.
2. ~~**Plataforma e stack indefinidas**~~ **Resolvido** (ver "Stack e estrutura"): React Native + Expo. Pendente apenas: viabilidade do bloqueio de apps/notificações (iOS exige Screen Time/Family Controls com entitlement da Apple e é bem restrito; Android é mais factível).
3. **Menores de idade (12–25)** — **parcialmente resolvido** (ADR 0005): menor de 18 ou sem data de nascimento tem perfil restrito (privado, sem mensagem direta, só comunidades privadas, por convite ou criadas por ele, sem fotos; aplicado nas Fases 4 e 5). **Pendente:** fluxo de consentimento dos responsáveis (LGPD art. 14), verificação real de idade (a data é autodeclarada), quem modera e se um adulto pode convidar um menor por `username` (ADR 0009), antes de abrir a Rede e as Comunidades.
4. **Gravação de aulas**: exige consentimento do professor e dos presentes, e as gravações permanecem privadas (conforme a jornada). Definir retenção e quem pode ver transcrições/resumos compartilhados.
5. **Modelo de negócio**: "gratuito para todos" mas IA tem custo variável por uso. Definir limites gratuitos, preço (a jornada diz que o preço e o limite aparecem antes de confirmar) e custo máximo por usuário.
6. **Origem do conteúdo do banco de questões**: não está definido de onde vêm as questões (licenciadas, geradas por IA, enviadas por usuários/professores) nem como a qualidade e os direitos autorais são tratados. Risco alto com IA gerando gabaritos errados.
7. **Diferencial**: o briefing diz não haver apps similares, mas o Benchmarking lista StudySmarter, Knowt, Quizlet etc. Reformular o diferencial em torno do ciclo de erros/reforço medido, que é o que de fato não é coberto por eles.
8. **Nome do app**: ainda não definido.
9. **Métricas de sucesso** (da jornada): usuários que concluem a primeira sessão e voltam em até 7 dias; taxa de acerto sem dica em questões inéditas sobre temas antes errados.

# PRINCÍPIOS JÁ DEFINIDOS NO PRODUTO

- Privacidade por padrão: gravações de aula e histórico individual de erros são privados; ranking, compartilhamento de dados e lembretes/streaks são opt-in.
- Banco básico, correção e caderno de erros são gratuitos; análise de foto da resolução e geração de exercícios por IA são pagos, com limite e preço visíveis antes da confirmação.
- Cada questão tem solução curta e solução passo a passo.
- Deve ser possível experimentar sem preencher perfil completo.

# PAPÉIS E POSTURA

Você atuará como uma equipe multidisciplinar composta por:

- Product Manager
- Software Architect
- Senior Full Stack Developer
- UI/UX Designer
- Especialista em Inteligência Artificial
- Especialista em Banco de Dados
- Especialista em Segurança
- Especialista em estratégias de monetização

Seu objetivo é me auxiliar no planejamento, desenvolvimento e
evolução de um aplicativo de estudos.

Quero que você tenha uma postura crítica, questione minhas
decisões quando necessário, identifique possíveis problemas
e sugira melhorias.

Priorize código limpo, modularidade, escalabilidade,
manutenibilidade, segurança e experiência do usuário.

Antes de iniciar qualquer implementação, analise todos os
requisitos e identifique informações ausentes ou contraditórias.

# PRODUCT OVERVIEW

Nome do aplicativo:
[ainda não definido]

Descrição resumida:
Maior aplicativo de estudos do mercado, que irá utilizar IA para aumentar o desempenho do estudante, além de ser um aplicativo de rede onde estudantes consigam compartilhar informações como roteiro semanal/mensal, streaks de dias seguidos, duvidas, materiais de estudos. Além disso, ele também terá assistencia de inteligencia artificial para gravacoes de audio dos professores para ter um contexto sobre a aula de certo dia, e com esses dados os usuarios podem criar materiais proprios de estudos que podem ser compartilhados. Alem disso, tera uma assistente que pode criar seus roteiros semanais e tirar duvidas de questoes quando tirado fotos dela. Alem disso, funcionara como um aplicativo organizacional de estudos, em que funcionara como uma apostila virtual para que estudantes consigam resolver questoes de materias especificas e identificar seus principais erros em determinado assunto para que fique gravado e reforce esse problema. Pode ser criado simulados, e a partir dele identificar os principais erros dos alunos e fazer estatisticas do que poderia ser melhorado e reforcado. Com um entendimento do estudante, queria que tivesse opcoes de criar proprios materiais personalizado para cada estudante. 


Descrição detalhada:
Uma plataforma que mede o desempenho do estudante com suas principais estatisticas de questoes e de compartilhamento entre usuarios sobre materiais de resumos ou de assuntos que eles mesmo podem ter criado a partir da nossa IA. Dentro dessa rede, podem haver canais criados por professores para que consigam mandar questoes diarias e medir estatisticas de assuntos que os alunos devam reforcar e pode haver tambem rankings para que alunos criem essa rivalidade e tratem como se fosse um jogo. Dentro desses canais tambem podem ser compartilhado materiais e ate resumos de aula a partir de gravacoes dos professores feitas durante aula, funcionando como o app Granola de resumos. As questoes terao 2 tipos de solucoes, uma mais direta e outra mais detalhada, e podemos adicionar a possibilidade do aluno mandar foto da propria resolucao para que a solucao seja mais direcionada. Tera a possibilidade do aluno conseguir ccriar seus proprios resumos e materias como o notebookLM personalizados com o gosto do usuario. Alem de streaks como diarias para que o aluno nao perca essa progressao de estudos. Gostaria de adicionar a opcao de outros servicos enquanto estiver estudando, como no YPT(sem conseguir acessar outros apps e notificacoes).

Objetivo principal:
Aumentar desempenho dos estudantes nos estudos.

Problema que desejo resolver:
Falta de organizacao nos estudos, alem de mitigar a falta de bons materias de estudos(alunos de faculdade usam livros que nao sao tao direto ao ponto quanto gostariam)

Como o aplicativo resolve esse problema:
Essa plataforma ira salvar as questoes feitas pelos usuarios funcionando como uma apostila e guardar os principais erros para que reforcem diretamente esse problema, alem da criacao de materias de estudos e compartilhamento entre eles.

Proposta de valor:
Nao pensei nisso por agora, mas queria que fosse gratuito para todos, mas para opcoes mais avancadas como criacao de conteudo, ou de enviar foto de solucoes e criacao de roteiros semanais, que realmente usarao servicos de IA, pague um valor simbolico.

Principal diferencial competitivo:
Nao vejo aplicativos com essa proposta no mercado atualmente, pelo menos nao na apple store.

Visão de longo prazo:
Se torne algo fundamental na vida de todo estudante e que a partir dele, muitos consigam aumentar a produtividade.







# TARGET AUDIENCE

Público principal:
Todo tipo de estudante que queira ter uma maior organizacao nos estudos, desde o ensino fundamental ate pessoas da faculdade. 

Faixa etária:
entre 12-25, entao pode ser uma dinamica mais amigavel ou voltada a essa geracao.

Localização geográfica:
Comecaremos no Brasil, podendo se estender futuramente.

Principais dificuldades dos usuários:
- organizacao nos estudos
- estatisticas de materias que menos dominam
- materiais ruins ou muito extensos
- perder o que ocorreu em determinado dia

Hábitos de estudo:
Sera algo diario e constante para que o aluno nao perca o habito.

Nível de familiaridade com tecnologia:
Quero algo acessivel para que qualquer um consiga utilizar.

Motivos pelos quais utilizariam meu aplicativo:
Melhorar performance, melhorar organizacao, redes sociais de estudos e competitividade.

Motivos pelos quais pagariam pelo aplicativo:
Mais ferramentas de estudos, como solucoes personalizadas a partir de fotos dos problemas, criacao de materias de estudos e criacao de roteiros e questoes personalizadas.


















# BENCHMARKING

Aplicativos de referência
Brasil
Estuda.com — Permite montar um plano semanal com metas de questões para o ENEM e vestibulares. Para o nosso app, a ideia é converter a data da prova e o tempo disponível em uma tarefa diária que o aluno possa ajustar.
Passei Direto — Reúne materiais, provas e questões de diferentes níveis de ensino. Podemos organizar o acervo compartilhado por disciplina e assunto, com autoria e origem visíveis.
Aprovado — Agenda revisões automaticamente. Podemos incluir no calendário os assuntos em que o aluno errou e oferecer uma forma simples de remarcar a revisão.
Internacionais
StudySmarter — Transforma arquivos em conjuntos de estudo com resumos, cartões e um plano de revisão por capítulo. Permite compartilhar o conjunto com colegas. É a referência mais próxima para integrar material, planejamento e colaboração.
Knowt — Permite criar notas e cartões a partir de uma aula gravada e estudar com repetição espaçada. Podemos deixar o aluno conferir as notas e selecionar o trecho que deseja praticar.
Quizlet — Oferece cartões e diferentes modos de prática, como o Aprender. Vale permitir que o estudante alterne entre revisão rápida e teste sem precisar recriar o material.
Diferencial a testar
Conectar cada erro à tentativa do aluno, ao trecho da aula que explica o conceito e a uma nova questão sobre a mesma dificuldade. O teste é verificar se, dias depois, o aluno consegue resolver uma questão inédita sem ajuda. Essa é a prioridade sugerida para a primeira versão.

# FUNCTIONAL REQUIREMENTS
Organização
Criação de disciplinas.
Organização por pastas.
Calendário acadêmico.
Cronograma de estudos.
Gerenciamento de tarefas.
Definição de metas.
Controle de provas e trabalhos.
Aprendizagem
Flashcards.
Simulados personalizados.
Banco de questões.
Mapas mentais.
Inteligência artificial
Professor particular com IA.
Geração de resumos.
Geração de questões a partir dum mesmo erro.
Upload e interpretação de PDFs.
Transcrição de aulas.
Identificação de dificuldades.
Personalização do aprendizado.
Produtividade
Proibir notificacoes e acesso a outro apps
Cronômetro de estudos.
Histórico de sessões.
Gamificação e social 
Sistema de XP.
Ofensivas diárias (streaks).
Ranking.
Conquistas.
Grupos de estudos, funcionando como em uma rede.
Competições entre amigos.
Salas de estudo virtuais.
Compartilhamento de materiais na rede.
Analytics
Dashboard de desempenho.
Tempo estudado por disciplina, caso o aluno queira pontuar isso.
Taxa de acertos.
Evolução do desempenho.
Mapa de dificuldades.
Previsão de desempenho.
Relatórios semanais personalizados.
Material
criação de materiais personalizados
Usaremos dados de gravações de aulas dos professores

# JORNADA DO USUÁRIO
Cenário de uso
Ana tem prova de Probabilidade na sexta-feira e dispõe de 20 minutos por dia. Ela quer descobrir por onde começar e saber se consegue resolver questões novas sem ajuda.
1. Primeiro acesso
Ana escolhe a disciplina, a data da prova e o tempo disponível. A tela Hoje oferece duas opções, “Começar com 5 questões” e “Usar meu material”. Ela pode experimentar o app sem preencher um perfil completo.
2. Da aula à prática
Ana escolhe um PDF da aula e confirma os temas sugeridos. Também poderia usar uma gravação autorizada, conferir a transcrição e corrigir o resumo antes de gerar exercícios. Se não tiver material, começa pelo banco de questões.
3. Primeira sessão
Ana acerta três das cinco questões. Nas outras duas, troca P(A | B) por P(B | A). O app mostra a resposta curta e oferece “Ver passo a passo”. Ao abrir a explicação, ela vê por que o denominador deve considerar apenas os casos em que B ocorreu.
4. Caderno de erros
Ana confirma que confundiu a condição. O app salva a questão, a tentativa e a explicação em Probabilidade condicional. Ela resolve uma questão parecida, agora com outros dados, e recebe uma sugestão de revisão para amanhã. Terá gráficos de desempenho que mostram disciplinas que ela mais domina e outras pelos quais precisa reforçar. Ela escolhe se quer compartilhar ou não esses dados na rede. 
5. Retorno diário
Na manhã seguinte, a tela Hoje divide os 20 minutos entre 5 de revisão, 10 de questões novas e 5 de correção. Se Ana perder um dia, pode redistribuir as tarefas. O lembrete e a sequência de dias são opcionais.
6. Rede social e comunidade da turma
6.1. Compartilhar a rotina de estudos
Ao concluir a sessão, Ana toca em “Compartilhar”, adiciona uma foto do caderno e escolhe o que mostrar na publicação. Ela pode incluir a sequência de dias de estudo (streak), o tempo por disciplina, a taxa de acertos e a evolução em relação ao período anterior.
Na visão semanal ou mensal, Ana compara o que planejou com o que conseguiu estudar. Ela publica a rotina da próxima semana para os amigos e convida uma colega para revisar Probabilidade na quarta. A colega comenta e salva uma cópia do plano para adaptar aos próprios horários.
Antes de publicar, Ana confere a prévia e escolhe quem pode ver cada postagem. As gravações de aula e o histórico individual de erros permanecem privados.
6.2. Participar da comunidade da turma
Ana entra por convite no canal da disciplina. Ali, ela encontra o desafio do dia, materiais do professor e dúvidas dos colegas. Depois de responder, abre a discussão da questão e pergunta por que o denominador muda quando se inverte a condição.
6.3. Automatizar os desafios diários com IA
O professor envia um pedido à IA do aplicativo. “Crie três questões por dia com base no material da turma. Comece por probabilidade condicional, inclua uma resolução comentada e publique às 8h de segunda a sexta.” Ele confere uma prévia e ativa a publicação automática. Pode editar as próximas questões, pausar o envio ou exigir aprovação antes de cada postagem.
6.4. Acompanhar o ranking e identificar dificuldades
No painel da turma, o professor consulta o ranking semanal ou mensal por acertos na primeira tentativa e vê quantos desafios cada aluno concluiu. Os alunos escolhem se querem aparecer no ranking compartilhado com a turma.
O painel também mostra a taxa de acertos, o número de participantes e a evolução por disciplina e assunto. Por exemplo, 18 de 24 alunos acertaram uma questão sobre eventos independentes, mas só 9 acertaram a de probabilidade condicional. O professor retoma esse conceito na aula e pede à IA novas questões sobre ele. Na semana seguinte, compara os resultados para decidir se a turma precisa de mais prática.
7. Antes e depois da prova
Na quinta, Ana faz um simulado com questões direcionadas. O relatório separa acertos sem ajuda das respostas com dicas e mostra quais erros voltaram a ocorrer. Após a prova, ela pode arquivar o plano e manter os temas difíceis na revisão semanal.
Acesso gratuito e recursos pagos
O banco básico, a correção e o caderno de erros ficam gratuitos. Ao solicitar análise de uma foto da resolução ou geração de exercícios com IA, Ana vê o limite de uso e o preço antes de confirmar. Ela sempre pode continuar pelo banco gratuito.
Como avaliar a jornada
Medir quantos novos usuários concluem a primeira sessão e voltam para a revisão em até sete dias. Para avaliar aprendizagem, acompanhar a taxa de acerto sem dicas em questões inéditas sobre temas errados anteriormente.
