> **Status:** aprovado pelo Renzo em 2026-12-21. Este é o plano geral de todas as fases; cada fase tem seu mini-plano em `docs/superpowers/plans/`.

# Plano: evolução do app em plataforma de estudos (Rede · Comunidades · Aprender · IA · Você)

Legenda: **[Você]** decidido pelo Renzo nesta conversa. **[Minha escolha]** proposta minha, com motivo; pode ser trocada.

## Context

O app hoje cobre só o ciclo erro → tentativa → revisão → tela Hoje (v1 do CLAUDE.md). Você quer transformá-lo em um ecossistema com rede social educacional, comunidades com canais em tempo real, aprendizado individual por matéria, modo foco, IA (tutor, materiais, gravação de aulas) e painel pessoal. O CLAUDE.md define rede social, IA e bloqueio de apps como fora da v1, então este plano muda o escopo do produto. O CLAUDE.md será atualizado ao fim de cada fase.

Decisões já tomadas:
- **[Você]** Ordem das fases: Fundação → Aprender → Produtividade → Rede → Comunidades → IA → Validação (Produtividade e Aprender alimentam Rede e IA, e não precisam de moderação nem de custo de IA).
- **[Você]** Menores de 18 (ou sem data de nascimento) entram com perfil restrito: perfil privado, sem mensagem direta, só comunidades privadas por convite, sem publicar fotos. Aprender, Você e IA funcionam para todos. O consentimento parental completo fica como pendência jurídica documentada, não resolvida por código.
- **[Você]** IA: adaptador Anthropic (chave no `.env` do backend) para texto e visão, e transcrição local com faster-whisper. Há uma interface de provedor para trocar depois.

## 1. Diagnóstico da arquitetura atual

**Backend** (`apps/api`, FastAPI + SQLAlchemy 2 async + Alembic, Postgres puro, Python 3.12):
- Módulos em `src/estudos/modules/`: `auth`, `users`, `subjects` (disciplinas, assuntos, `enrollments`), `questions`, `attempts`, `mistakes`, `reviews` (Leitner), `today` (alocação 25/50/25), `stats`. Registro de modelos em `src/estudos/models.py`, rotas em `main.py`.
- `core/`: `db.py` (mixins), `deps.py` (`CurrentUser`, `SessionDep`), `security.py`, `config.py`.
- Auth próprio: argon2id, JWT de 15 min, refresh rotativo com detecção de reuso. Há duas migrations (`3c04026640f3`, `26e1b88e5344`).
- `Subject.owner_id` NULL = catálogo; não nulo = matéria personalizada do usuário. `visible_subjects(user)` já isola o que cada um vê. Isso é a base do "Outros".
- Dados: 25 disciplinas, 119 assuntos, ~1 questão por assunto, sem passo a passo. Há `Renzotheus_ENEM_120_questoes_com_gabarito.txt` não rastreado na raiz (não é tocado).
- **Lacunas:** `users` só tem e-mail, senha e nascimento (sem nome, foto, bio, fuso). Não há armazenamento de arquivos, WebSocket, fila de tarefas, rate limiting, moderação, tempo de estudo, streak, múltiplas provas ou preferências. `attempts.seconds` mede só tempo por questão. Questões são sempre múltipla escolha (`choices` JSONB, `correct_answer` string).
- O README cita Supabase, mas o CLAUDE.md decidiu "sem Supabase". Vale o CLAUDE.md; o README será corrigido.

**Mobile** (`apps/mobile`, Expo SDK 58, Expo Router, TanStack Query, ~2.250 linhas):
- 4 abas (`(tabs)/index|praticar|erros|voce`), rotas de apoio `sessao.tsx`, `erros/[id].tsx`, `praticar/[subjectId].tsx`, `onboarding.tsx`, grupo `(auth)`. O guard em `(tabs)/_layout.tsx` redireciona ao onboarding sem matrícula.
- `src/api/`: `client.ts` (refresh com fila), `session.tsx`, `tokens.ts` (SecureStore; web em memória), `hooks.ts` (todos os hooks TanStack), `types.ts` escritos à mão.
- `src/ui/`: `tokens.ts` **estático e só claro**, `Card`, `Button`, `Chip`, `Screen`, `Field`, `ChoiceRow`, `ProgressRing`, `ErrorState`, `subjectColor`. Fontes Bricolage Grotesque + Inter, cartões pastel (identidade a preservar).
- Streak e lembretes na tela Você são só interface (Switch sem backend), o que viola a regra "sem botões decorativos"; serão ligados a backend real.
- Testes: pytest (auth, ciclo, scheduler, allocation, importer…) e Jest (`__tests__/*.test.tsx`, uma suíte por tela).

## 2. O que será reaproveitado

| Existente | Destino |
|---|---|
| Auth, `CurrentUser`, refresh, `api()` client | Intactos; só ganham `username`, `timezone` e rate limiting |
| `subjects/topics/questions/attempts/mistakes/reviews/today/stats` | Intactos; ganham endpoints novos (por matéria, período, múltiplas provas). Sem apagar tabela nem coluna |
| `reviews/scheduler.py`, `today/allocation.py` | Intactos (lógica pura testada) |
| Tela Hoje (`index.tsx`) | Vira seção "Hoje" dentro de **Você** |
| Praticar + `praticar/[subjectId]` | Vira a lista de matérias e o assunto dentro de **Aprender** |
| Erros + `erros/[id]` | Vira a seção "Erros" de cada matéria em **Aprender** (e atalho global) |
| `sessao.tsx` | Mantida como fluxo de questões, aberta a partir de Aprender e Você |
| `Card`, `Button`, `Chip`, `ProgressRing`, `ChoiceRow`, `Field`, `ErrorState`, `subjectColor` | Base do design system (viram "theme-aware") |
| Hooks TanStack e `types.ts` | Continuam; divididos por domínio (`api/learn.ts`, `api/social.ts`...) |
| Matrícula/`daily_minutes` | Mantidos; viram "metas" da matéria |

## 3. Arquitetura futura

Monólito modular FastAPI (sem microsserviços). Cada contexto com `models / schemas / service / router` e **permissões no `service`, nunca só na UI**.

Novos módulos em `apps/api/src/estudos/modules/`:
`profiles` (perfil público, privacidade, seguidores) · `social` (posts, comentários, apoios, salvos, feed, busca) · `communities` (comunidades, canais, membros, convites, mensagens, reações) · `materials` (biblioteca por matéria, flashcards, salvar de posts/mensagens) · `files` (upload/validação) · `study` (sessões, provas, metas, atividade/streaks) · `moderation` (denúncias, bloqueios) · `ai` (provedores, tutor, geração, preferências, uso/quotas, gravações).

Novos itens em `core/`:
- `storage.py`: interface `Storage` com `LocalDiskStorage` (dev) e `S3Storage` (prod, S3-compatível). Download só por endpoint autenticado ou URL assinada de curta duração. **[Minha escolha]**
- `realtime.py`: WebSocket do FastAPI com fan-out por **Postgres LISTEN/NOTIFY** (só ids no payload, limite de 8 kB). Funciona com vários workers sem Redis. O histórico vem por REST com cursor, e o cliente reconecta e busca o que perdeu. Redis só se um dia o volume exigir. **[Minha escolha]**
- `jobs.py`: fila em tabela `jobs` com `SELECT … FOR UPDATE SKIP LOCKED` e um worker (`python -m estudos.worker`) para transcrição, geração e extração de PDF. Sem Celery. **[Minha escolha]**
- `ratelimit.py`: janela deslizante por usuário/IP (em memória por processo; documenta que, com mais de uma instância, migra para Postgres/Redis). Aplicado em login, registro, upload, posts, mensagens e IA.
- `permissions.py` por módulo (`can_view_community`, `can_post_channel`…) com testes unitários exaustivos por papel.

**IA (`modules/ai/`):** protocolos `LLMProvider` (texto, visão, streaming), `Transcriber`, `Embedder`; roteador por camada de custo (modelo barato para classificação/resumo curto, capaz para tutor e geração longa); IDs de modelo vêm de configuração, não do código. Tabela `ai_usage` + quotas diárias/mensais por usuário checadas antes de cada chamada. Contexto do aluno é montado por um `ContextBuilder` que só inclui fontes que o usuário autorizou (matéria atual, erros recentes do assunto, materiais escolhidos), nunca o perfil inteiro. Material gerado leva `ai_generated = true` e é rotulado na interface. RAG com pgvector só entra se o contexto direto não bastar.

**Mobile:** design system em `src/ui/` com `ThemeProvider` (claro/escuro, pois `userInterfaceStyle` já é `automatic`); dados por domínio em `src/api/`; telas só compõem componentes. Gráficos próprios sobre `react-native-svg` (já instalado), sem nova biblioteca de gráficos. **[Minha escolha]**

## 4. Navegação e telas

Abas: **Rede · Comunidades · Aprender · IA · Você**, nesta ordem, com ícones lucide (`Newspaper`, `Users`, `BookOpen`, `Sparkles`, `User`).

```
(tabs)/rede/        index (feed Para você | Seguindo + busca), post/[id], novo, perfil/[userId]
(tabs)/comunidades/ index (minhas), [id] (canais), [id]/canal/[channelId], nova
(tabs)/aprender/    index (cartões de matéria + "+"), adicionar, [subjectId] (Visão geral | Questões | Materiais),
                    foco (configurar) , sessao (questões, atual sessao.tsx), erros/[id]
(tabs)/ia/          index (3 cartões), tutor, criar, gravar
(tabs)/voce/        index (perfil + Hoje + metas), streaks, estatisticas, provas, configuracoes
```

Mapa antigo → novo: Hoje → Você/Hoje · Praticar → Aprender · Erros → Aprender/[matéria]/Questões (+ atalho) · Você → Você.

Fase 1 entrega Rede, Comunidades e IA como telas "Em construção" com texto honesto e **sem botões**, para respeitar "nada decorativo". **[Minha escolha]**

## 5. Alterações no banco (todas por migrations Alembic aditivas; nada é apagado)

| Fase | Mudança |
|---|---|
| 1 | `users` + `username` (único, nulo até escolher), `display_name`, `bio`, `avatar_file_id`, `timezone` (padrão `America/Sao_Paulo`), `profile_visibility`. Tabela `files` (owner, storage_key, mime, size, sha256). Tabela `user_settings` (lembretes, streak opt-in, meta diária, retenção de gravações) |
| 2 | `enrollments` + `color`, `icon`. `questions` + `created_by`, `kind` (`mcq`/`open`); índice `(user_id, created_at)` em `attempts`. `study_sessions` (user, subject, started_at, ended_at, planned_seconds, studied_seconds, method, goal, `client_id` único para idempotência, `focus_level`). `materials` (owner, subject, kind, title, body, file_id, url, `origin`, `source_ref`, `ai_generated`), `flashcards` (material, front, back, stage, due_at). Matéria "Outros" usa `Subject.owner_id` e assuntos próprios; questões próprias só entram em assunto da própria matéria |
| 3 | `exams` (user, subject, date, title) — migra `enrollments.exam_date`, que continua preenchido para compatibilidade; `activity_days` (user, local_date, studied_seconds, questions_answered) gravada na escrita com o fuso do momento, com backfill das tentativas existentes |
| 4 | `follows`, `posts` (autor, comunidade opcional, kind, título, corpo, subject/topic, payload de questão JSONB, visibilidade, `deleted_at`), `post_attachments`, `post_supports`, `comments` (parent, `is_accepted`), `saved_posts`, `reports`, `blocks`. Busca com `pg_trgm` + `unaccent` + `tsvector('portuguese')` |
| 5 | `communities` (visibilidade, política de entrada), `community_members` (papel admin/moderator/member, status), `channels` (público/privado), `channel_members`, `messages` (reply, anexos, menções, `deleted_at`), `message_reactions`, `invitations` |
| 6 | `ai_conversations`, `ai_messages`, `ai_preferences`, `ai_usage`, `recordings` (consentimento com data, `delete_after`), `transcripts` (segmentos com confiança), `jobs`; `material_chunks` com pgvector, se RAG for aprovado |

Regra de streak **[Minha escolha, a validar]**: o dia está ativo com **uma sessão concluída de pelo menos 5 minutos efetivos, ou 5 questões respondidas**, no fuso do usuário. Abrir o app não conta. A regra fica documentada em `docs/streaks.md`.

Salvar material de canal ou post cria uma linha em `materials` do estudante e **copia o arquivo** (cópia no `storage`), para que apagar o original não quebre a biblioteca nem a LGPD. A permissão de acesso é checada no momento de salvar.

## 6. Novos componentes e serviços

- **UI:** `ThemeProvider`/`useTheme`, `Text` tipográfico, `Avatar`, `ListItem`, `SegmentedControl`, `BottomSheet`, `FAB`, `SearchBar`, `EmptyState`, `Skeleton`, `Badge` ("Gerado por IA", "Questão do banco"), `Toast`, `BarChart`, `LineChart`, `DonutChart`, `Calendar` (streaks), `PostCard`, `MessageBubble`, `MaterialRow`, `SaveToSubjectSheet` (um só componente reutilizado por Rede, Comunidades e IA).
- **Serviços:** `StudyService` (sessão atualiza matéria, perfil e streak numa transação), `MaterialService.save_from(source)`, `FeedService` (ranking simples: recência + matéria em comum com as matrículas + comunidade seguida + apoios), `PermissionService`, `AIService` + `ContextBuilder`, `ModerationService` (bloqueios aplicados em feed, comentários, mensagens e busca).
- **Integrações pedidas (seção 9 do seu texto):** todas passam por `SaveToSubjectSheet`/`MaterialService` e pelo `StudyService`; o botão "enviar ao Tutor IA" abre `ia/tutor` com a questão como contexto; "publicar resposta da IA" cria um `post` ou `message` com o texto.

## 7. Dependências e integrações externas

| Item | Quando | Observação |
|---|---|---|
| `expo-image-picker`, `expo-document-picker`, `expo-file-system` | 2/4 | Uploads. Funcionam no Expo Go |
| `expo-audio` | 6 | Gravação. Em segundo plano exige *development build* |
| `expo-notifications`, `expo-keep-awake` | 3 | Lembretes locais e tela ligada. Push remoto exige dev build |
| `@react-native-async-storage/async-storage` | 3 | Fila local de sessões pendentes e recuperação se o app fechar |
| `expo-dev-client` + EAS Build | 3 | Só para o módulo nativo de foco; não necessário até lá |
| `slowapi` ou implementação mínima | 1 | Rate limiting |
| `python-multipart`, `pypdf`, `python-magic` ou checagem de assinatura | 2/4 | Upload, validação por conteúdo, texto de PDF |
| `anthropic` (SDK Python) | 6 | Chave `ANTHROPIC_API_KEY` no `.env`, nunca no app |
| `faster-whisper` | 6 | Transcrição local; pesada em CPU, roda no worker |
| Modelo de embeddings local (ex.: `fastembed`) + `pgvector` | 6, opcional | A Anthropic não oferece embeddings |
| Storage S3-compatível (R2/MinIO/S3) | produção | Em dev usa disco local |

**Credenciais/serviços que o usuário precisa fornecer:** `ANTHROPIC_API_KEY`; conta de storage em produção; conta Apple Developer (foco no iOS); conta Google Play. Sem a chave, a Fase 6 não entrega respostas reais e eu **não** simulo resposta de IA como se fosse real.

## 8. Limitações técnicas

- **Modo foco.** O Expo Go não carrega módulos nativos; tudo abaixo exige *development build*.
  - **Android:** dá para ativar "Não perturbe" via `NotificationManager` (o usuário concede acesso à política) e fixar o app com `startLockTask` (screen pinning, o usuário confirma e pode sair). Bloquear outros apps por AccessibilityService/UsageStats é possível, mas a Play Store restringe esse uso e pede justificativa. Chamadas de emergência nunca são afetadas.
  - **iOS:** só pelo framework Family Controls/ManagedSettings (Screen Time). Exige um *entitlement* aprovado pela Apple, módulo nativo em Swift (ou biblioteca comunitária) e não funciona no simulador nem no Expo Go.
  - **Web:** não bloqueia nada. Só dá para manter a tela ligada (Wake Lock) e detectar que a aba perdeu o foco.
  - **Modo foco no app (todas as plataformas, entregue na Fase 3):** cronômetro em tela cheia, notificações do próprio app silenciadas, tela sempre ligada, contagem de saídas do app (`AppState`) registrada como interrupções. A tela diz de forma explícita que **o app não bloqueia outros aplicativos neste dispositivo**. O que falta para o nativo fica em `docs/modo-foco-nativo.md`.
- **Tempo real:** LISTEN/NOTIFY serve para dezenas ou centenas de usuários simultâneos por canal; acima disso, Redis ou broker dedicado.
- **Gravação de aula:** transcrição local em CPU é lenta (tempo de processamento maior que a aula); aulas longas rodam no worker e a tela mostra o estado. Gravar com tela bloqueada precisa de dev build. A autorização do professor e dos presentes é responsabilidade do usuário; o app exige confirmação explícita registrada com data.
- **Qualidade da transcrição:** trechos de baixa confiança são marcados na interface; a IA é instruída a não completar o que não está no áudio e o resumo cita os segmentos de origem.
- **Busca/recomendação:** Postgres full-text + trigram; sem sistema de recomendação complexo. Moderação automática por IA fica fora; começa com denúncia, bloqueio e moderadores da comunidade.
- **Moderação da plataforma:** denúncias de conteúdo público precisam de alguém que as leia. Antes de abrir a Rede para usuários reais, é preciso definir quem faz isso.
- **Direitos das questões:** continua pendente a autorização das bancas (README). Questões de usuários e da IA ficam separadas do banco oficial por `source`/`created_by`/`ai_generated`.

## 9. Riscos da refatoração

1. **Escopo:** é o produto inteiro de uma vez. Mitigação: cada fase termina com app funcional, testes verdes e CLAUDE.md atualizado; cada fase tem seu próprio mini-plano detalhado antes de codar.
2. **Tokens de design estáticos:** todas as telas usam `tokens.colors.*` direto. O tema claro/escuro exige trocar para `useTheme()` em todas as telas (mecânico, mas toca tudo). Fica na Fase 1, com os testes existentes protegendo.
3. **Mover rotas** quebra os 9 arquivos de teste das telas e links. Mitigação: mover com os testes junto, uma aba por vez; manter `sessao.tsx` onde está até a Fase 2.
4. **Migrations em dados reais:** só aditivas e reversíveis. `exams` e `activity_days` têm backfill, testado contra cópia do `estudos_test`.
5. **Permissões de comunidade/canal/material** são o ponto de vazamento mais provável. Mitigação: um único `permissions.py`, testes por papel e por visibilidade (incluindo "usuário A não lê o canal privado de B") antes de qualquer UI.
6. **Menores:** se a regra do perfil restrito falhar no backend, expõe dados de um menor. As restrições são aplicadas no `service`, com testes por faixa etária. Usuário sem data de nascimento é tratado como menor.
7. **Custo da IA:** sem quota por usuário, uma conta pode gerar gasto ilimitado. A quota é pré-requisito do primeiro endpoint de IA.
8. **Armazenamento de áudio/PDF:** crescimento de custo e dado pessoal sensível. Retenção configurável e exclusão em cascata são obrigatórias.
9. **pgvector no banco local:** o cluster `.devdb` (Postgres 18) pode não ter a extensão; o `docker-compose` usa a imagem com pgvector. Verificar antes da Fase 6.
10. **Streak e fuso:** viagem ou mudança de fuso pode alterar dias passados; por isso `activity_days` grava o dia local no momento da escrita.

## 10. Plano de implementação por fase

Ao fim de **cada** fase: `uv run pytest`, `uv run ruff check .`, `npx jest`, `npx tsc --noEmit`, migration subindo e descendo, subir a API e conferir no Expo (web) o fluxo da fase, atualizar CLAUDE.md e ADR em `docs/decisoes/`.

**Fase 1 — Fundação**
- Backend: campos de perfil/fuso em `users`, tabelas `files` e `user_settings`, `core/storage.py`, `core/ratelimit.py`, `core/permissions` base, regra `is_restricted_minor(user)`.
- Mobile: `ThemeProvider` claro/escuro, tipografia, componentes base novos, 5 abas com ícones, telas "Em construção" (Rede, Comunidades, IA), migração das 4 telas atuais para a nova árvore sem perder função (Hoje dentro de Você, Praticar/Erros dentro de Aprender).
- Docs: ADRs (modular, tempo real, storage, IA, menores), correção do README (sem Supabase), CLAUDE.md.
- Pronto quando: todos os testes antigos passam adaptados e nenhum fluxo atual foi perdido.

**Fase 2 — Aprender**
- Cartões de matéria (progresso, horas, acerto), `+` com busca dinâmica (`GET /subjects` com `q`, matérias do catálogo + "Outros"), criação de matéria própria com assuntos e questões próprias, dashboard por matéria (Visão geral, gráficos barras/rosca/por assunto, filtros semana/mês/total, estados vazios), Questões (filtro por assunto, erros, salvas, histórico), Materiais (PDF, imagem, link, anotação, flashcards manuais, busca, remoção).
- Backend: `GET /subjects/{id}/overview?period=`, `study_sessions` + `POST /study-sessions` e cronômetro livre mínimo (para as horas serem reais), `materials`, `files` com validação (tipo por assinatura, limite de tamanho), `questions.created_by`.
- Todo indicador vem do banco; sem dado, aparece estado vazio.

**Fase 3 — Produtividade (Você + modo foco)**
- Você: perfil, Hoje (cronograma, redistribuir, metas, botão "iniciar estudo planejado" levando à atividade), múltiplas provas (`exams`), streaks (calendário, atual/maior, dias ativos) com regra documentada, estatísticas consolidadas, lembretes locais reais, configurações.
- Modo foco: Pomodoro, livre, personalizado; meta e matéria; encerrar antes com confirmação; sessão atualiza matéria, perfil e streak; modo no app em todas as plataformas. Módulo nativo Android (DND + screen pinning) como etapa opcional dentro da fase, com dev build; iOS documentado, aguardando entitlement.

**Fase 4 — Rede**
- Perfis públicos, seguir, posts (todos os tipos pedidos), feed Para você/Seguindo, comentários e respostas, apoio, salvar (no marcador e na matéria), compartilhar, denunciar, bloquear, solução aceita em dúvidas, busca (usuários, comunidades, matérias, assuntos, posts, questões).
- Perfil restrito para menores aplicado no backend; nenhum dado de desempenho exposto sem opt-in.

**Fase 5 — Comunidades**
- Comunidades públicas/privadas, canais, papéis, convites, aprovação de entrada, mensagens com resposta/reação/menção/anexo/questão compartilhada, WebSocket com reconexão e recuperação, "Salvar material" na matéria, criação por "+" (comunidade, canal, grupo privado), moderação básica por papéis.

**Fase 6 — IA**
- Camada de provedores, quotas e `ai_usage` primeiro. Depois: Tutor (texto, foto, PDF, dicas sem resposta, semelhantes, salvar em matéria), Criar materiais (resumo, flashcards, mapa mental, lista, simulado, guia, revisão) com preferências editáveis, e Gravar aula (consentimento, pausa/retoma/cancela, anotações, worker de transcrição, estados de processamento, baixa confiança, revisão e salvar, retenção).

**Fase 7 — Validação**
- Testes de integração dos fluxos da seção 9, matriz de permissões (comunidade/canal/material/menor), carga básica de WebSocket e feed, índices revisados com `EXPLAIN`, revisão de acessibilidade e responsividade (web/tablet), revisão de segurança (uploads, rate limit, IDOR), correção de bugs.

## Pendências fora do código (informar, não resolver)

- Parecer jurídico sobre consentimento parental (LGPD art. 14).
- Autorização das bancas para usar questões originais.
- Conta e aprovação do entitlement Family Controls na Apple.
- Quem modera denúncias antes do lançamento da Rede.
- Preço, limites gratuitos e custo máximo de IA por usuário (decisão em aberto #5).
- Política de retenção padrão das gravações (proposta: 30 dias, configurável).

## Verificação (como testar de ponta a ponta)

- Backend: `cd apps/api && uv run pytest && uv run ruff check .`; `uv run alembic upgrade head` e `downgrade -1` em banco com dados do seed; servidor com `.venv/bin/uvicorn estudos.main:app --reload`.
- Mobile: `cd apps/mobile && npx jest && npx tsc --noEmit`; `npx expo start`, abrir a web, entrar com a conta de teste e percorrer a fase.
- Permissões: testes que logam como dois usuários e confirmam 404/403 em canal privado, material, mensagem, gravação e perfil de menor.
- IA: sem `ANTHROPIC_API_KEY` os endpoints respondem 503 com mensagem clara; com a chave, conferir `ai_usage` e bloqueio ao exceder a quota.
- Modo foco: conferir no aparelho Android e no iOS o que é bloqueio real e o que é apenas modo no app, e se o texto da tela diz isso.
