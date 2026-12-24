# Fase 5 — Comunidades: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar a aba Comunidades: comunidades públicas e privadas com canais, papéis (administrador, moderador, membro), convites, pedidos de entrada, mensagens em tempo real (texto, resposta, reação, menção, anexo e questão do banco), salvar material de um canal na matéria e moderação por papéis e por denúncia. A Rede ganha a comunidade relacionada ao post. Tudo com a regra de menores e o controle de acesso aplicados **no backend**.

**Architecture:** Um módulo novo e aditivo, `communities` (modelos, regras puras, visibilidade, serviços e rotas), mais `core/realtime.py` (WebSocket com `LISTEN/NOTIFY`, ADR 0002). A leitura de canal e de mensagem tem **uma só definição** em duas formas que precisam concordar: funções puras em `communities/policy.py` e predicados SQL em `communities/visibility.py`, com teste de paridade (o mesmo padrão da Fase 4). Toda rota que lê comunidade, canal, mensagem ou arquivo passa por eles; o que o usuário não pode ver responde **404**. O WebSocket só carrega **ids**: ao receber um aviso o app relê a primeira página pela API REST, que é onde a permissão é conferida. A cópia de anexos para a biblioteca é extraída do `social/library.py` e passa a servir post e mensagem.

**Tech Stack:** FastAPI (WebSocket do próprio FastAPI; a biblioteca `websockets` já vem com `fastapi[standard]`), SQLAlchemy 2 async, Alembic, asyncpg (conexão dedicada para `LISTEN`), Postgres (apps/api); Expo SDK 58, Expo Router, TanStack Query, `WebSocket` global do React Native e da web, Jest + Testing Library (apps/mobile). **Nenhuma dependência nova** nos dois lados.

**Spec:** `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (seções 4, 5, 6, 8, 9 e 10 "Fase 5"). ADR 0002 (tempo real), ADR 0005 (menores) e ADR 0008 (Rede) são as regras de base. Fases 1 a 4 já estão na `master`.

## Global Constraints

- Idioma de textos, commits e comentários: pt-BR. Commits no padrão do repositório (`api: …`, `mobile: …`, `docs: …`) e terminados com `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Migrations só aditivas e reversíveis, com **constraints e índices nomeados**; rodar `alembic upgrade head`, `downgrade -1`, `upgrade head` e `alembic check` ("No new upgrade operations detected"). `pg_dump` do banco de dev antes da migration, para o scratchpad (nunca para dentro do repositório). Nada é apagado. `down_revision = "3ac742466ce8"`.
- Backend em `apps/api`: Python 3.12, `.venv/bin/pytest` (neste ambiente `uv run` falha dentro de scripts), `.venv/bin/ruff check .` e `ruff format`; linha ≤ 100. Scripts: `.venv/bin/python`. O `conftest.py` cria o esquema com `create_all` e limpa as tabelas do `Base.metadata`: toda tabela nova entra em `models.py`.
- Mobile em `apps/mobile`: `npx jest`, `npx tsc --noEmit`; alias `@/` = `src/`; testes em `__tests__/`. Rodar API e mobile **em sequência**, nunca juntos. O Postgres de dev (`.devdb` na **raiz do repositório**, porta 5434) pode ter parado: subir com `/usr/lib/postgresql/18/bin/pg_ctl -D .devdb/data -o "-p 5434 -k /tmp -c listen_addresses=127.0.0.1" -l .devdb/pg.log start` a partir da raiz.
- **`SessionDep` usa `scope="function"`** (commit antes da resposta, ADR 0008): toda escrita é visível quando o cliente recebe o 2xx. Todo `pg_notify` é emitido **na mesma transação** da escrita, para só disparar depois do commit.
- Nenhum botão decorativo e nenhum dado simulado como real. Um controle só aparece quando a função existe. Texto de usuário é **sempre renderizado como texto puro** (sem HTML, sem links clicáveis, sem markdown).
- Isolamento: comunidade, canal, mensagem, convite ou arquivo que o usuário não pode ver responde **404** com a mesma mensagem de um id que não existe (nunca 403, nunca um texto diferente). **403** só quando o recurso é visível e falta papel ou participação ("você não é moderador", "informe seu nome de usuário…").
- **Todo caminho que referencia `files.id` trava o arquivo (`FOR UPDATE`) e confere `in_use()`** (lição da Fase 4): anexo de mensagem e imagem de comunidade entram em `files.service.in_use()` e em `_READ_GRANTS`. A FK de `message_attachments.file_id` **não** é `CASCADE` (`NO ACTION`, verificada no fim do comando): uma trava esquecida vira erro e não perda silenciosa, e apagar um usuário continua funcionando porque as mensagens dele saem na mesma cascata.
- **Nenhum dado de desempenho, histórico de estudo, sequência, e-mail, data de nascimento ou fuso é devolvido por rota de Comunidades.** Lista de membros mostra só `id`, `username`, `display_name`, foto legível e papel.
- Contraste de texto ≥ 4,5:1 e de elementos gráficos ≥ 3:1 nos dois temas; estado nunca só por cor. Texto sobre cartão pastel usa `onPastel`/`onPastelMuted`.
- Não tocar em `Renzotheus_ENEM_120_questoes_com_gabarito.txt` (arquivo do usuário, não rastreado; nunca `git add` dele; nunca `git add -A`). As portas 8000 e 8081 podem ser do usuário: **não encerrar**; subir as próprias em 8001/8082 e encerrar só pelo pid.

## Definições (valem para API, telas e ADR 0009)

- **Pode participar** = como na Fase 4 (adulto com data de nascimento e `username`). **Menor restrito** = `is_restricted_minor` (menor de 18 ou sem data).
- **Comunidade:** `name` 3 a 60; `description` ≤ 500; `category` ∈ `enem, vestibular, concurso, faculdade, escola, idiomas, tecnologia, outro`; `visibility` ∈ `public, private` (**imutável depois de criada**: tornar pública uma comunidade que já tem menores quebraria a regra de menores); `join_policy` ∈ `open, approval` (pública) ou `invite` (privada, sempre); imagem opcional (PNG, JPEG ou WebP). Apagar é lógico (`deleted_at`) e some para todos. "Grupo privado com amigos" **não é outra entidade**: é uma comunidade privada criada pelo atalho "Grupo de estudos" do app.
- **Papéis e estados** (`community_members`): `role` ∈ `admin, moderator, member`; `status` ∈ `active, pending` (pedido de entrada em pública com `approval`), `banned`. Quem cria é `admin`. **Sempre há pelo menos um admin ativo**: rebaixar, remover, banir ou sair sendo o último admin → 409 "transfira a administração ou apague a comunidade".
- **Poderes:** *member*: ler, escrever, reagir, denunciar, salvar, sair. *moderator*: tudo do member e ainda criar/editar canal, adicionar e tirar gente de canal privado, convidar, aprovar ou recusar pedidos, apagar qualquer mensagem da comunidade, remover e banir **members**. *admin*: tudo do moderator e ainda mudar papéis (qualquer um, menos rebaixar o último admin), remover e banir moderators e members, editar a comunidade, apagar canais e apagá-la. Ninguém muda o próprio papel. Banido de pública nunca volta (404 ao tentar entrar); admin pode desbanir.
- **Quem vê a comunidade (senão 404):** não apagada **e** (membro `active`, **ou** pública **e** o visitante participa da rede **e** não está banido). Privada → só membro ativo. **Menor restrito** só vê comunidade **privada** da qual é membro ativo: nunca descobre, lê, pede nem entra em pública.
- **Quem lê um canal:** vê a comunidade **e** o canal não está apagado **e** (canal `public`, **ou** é membro do canal, **ou** é `admin` ativo da comunidade). Em comunidade pública um **não membro** que participa da rede lê os canais públicos (prévia) mas não escreve; em privada exige ser membro ativo. **Quem escreve** = membro `active`, lê o canal e (comunidade privada **ou** participa da rede).
- **Mensagem legível** para um visitante = lê o canal **e** não está apagada **e** (é o autor, **ou** (não está oculta **e** não há bloqueio entre os dois em nenhum sentido **e** (comunidade privada **ou** o autor é maior de idade com data conhecida))). Mensagem apagada, oculta ou de bloqueado **é omitida** da lista (não vira marcador); uma resposta cujo alvo não é legível mostra `reply_to = {unavailable: true}`.
- **Mensagem:** `body` ≤ 2000 (opcional se há anexo ou questão; a mensagem precisa de ao menos um dos três); até **4 anexos** (PNG, JPEG, WebP ou PDF, os já aceitos pelo `/files`); `reply_to_id` opcional, de mensagem **legível do mesmo canal**; `question_id` opcional, só de questão do **catálogo** (`subjects.owner_id` nulo), compartilhada **sem o gabarito** (o destinatário toca em "Resolver" e abre a sessão de uma questão que já existe). **Menções:** tokens `@username` do corpo (até 10) que sejam membros que leem o canal viram `mentions`; o servidor devolve `mentions_me` por mensagem; não há notificação. **Reações:** código ∈ `like, heart, laugh, party, think, check`, uma de cada código por usuário e mensagem; a resposta traz a contagem e as do próprio usuário. Sem editar mensagem; apagar o próprio é lógico e **limpa o corpo**; apagado por moderador guarda `deleted_by` e o corpo (prova de denúncia).
- **Menor restrito em canal:** só texto, PDF, reação, resposta e questão do catálogo; **não envia imagem** nem define imagem de comunidade (decisão minha, de "sem publicar fotos" do plano; troca de uma linha em `policy.can_send_image`). Só convida por `username` dentro das comunidades **privadas** que administra ou modera.
- **Convite:** `moderator`/`admin` convida por `username` exato; alvo inexistente, bloqueado em qualquer sentido, sem `username` ou que não pode entrar (menor restrito para comunidade pública) → o mesmo 404; convite pendente único por (comunidade, alvo), ≤ 100 pendentes por comunidade; o convidado aceita (vira `member` ativo) ou recusa; quem convidou pode revogar. Convidar um menor restrito para comunidade **privada** é permitido (`policy.can_invite`); o aceite é sempre explícito. **Risco declarado** no ADR: um adulto pode convidar um menor por `username`; é a regra do ADR 0005 ("privada por convite") e fica na lista de bloqueios antes de usuários reais.
- **Quem vira menor restrito** (data muda para menor ou é apagada, em `PATCH /me`): sai de **todas** as comunidades públicas (membro, pedido e convite pendentes); se era o último admin de uma pública, o membro ativo adulto mais antigo com papel `moderator` (senão `member`) assume `admin`, e sem ninguém a comunidade é apagada (lógica); as mensagens dele em comunidade pública deixam de ser legíveis aos outros (regra "autor adulto" acima); nas privadas nada muda. Quem perde o `username` continua membro, mas não escreve em pública.
- **Limites de abuso:** por IP e em memória: `community` (criar) 5/60 s, `join` 20/60 s, `invite` 20/60 s, `message` 30/60 s, `reaction` 60/60 s. Por usuário: ≤ 10 comunidades criadas e ≤ 50 participações ativas (409), ≤ 20 canais por comunidade (409), ≤ 500 mensagens a cada 24 h (429; contagem sem trava: uma corrida pode passar um pouco do teto, limitada pelo IP).
- **Tempo real:** `WebSocket /ws`. A primeira mensagem do cliente é `{"type":"auth","token":"<jwt>"}` em até 10 s (senão fecha 4401); depois `{"type":"subscribe","channel_id":"<uuid>"}` (≤ 20 por conexão) → `{"type":"subscribed","channel_id"}`, ou `{"type":"error","code":"not_found"}` **idêntico** para canal inexistente e proibido; `{"type":"unsubscribe",…}`. O servidor envia só `{"type":"event","channel_id"}` (algo mudou: mensagem nova, apagada, oculta ou reação) e `{"type":"revoked","channel_id"}` (perdeu o acesso: o servidor remove a assinatura). A conexão fecha no vencimento do token (4401; o app renova e reconecta); ≤ 5 conexões por usuário; quadro de entrada ≤ 4 KB. O `NOTIFY` carrega só ids. O app, ao receber `event` ou ao reconectar, **relê a primeira página** da lista; sem WebSocket usa polling de 10 s.
- **Moderação:** `reports.target_type` ganha `message`; 3 denunciantes distintos ocultam (`hidden_at`) como em post e comentário; o autor continua vendo a sua mensagem com o rótulo "Em análise". O operador usa `scripts/reports.py` (agora também para `message`); **continua sem painel e sem responsável definido**.
- **Salvar mensagem na matéria:** quem lê a mensagem copia para a biblioteca: cada anexo vira um material com arquivo novo (bytes copiados com chave nova); mensagem sem anexo vira nota com o texto (e o enunciado da questão, **sem gabarito**); `origin="message"`, `source_message_id`, `source_label` = `"@autor · #canal"` (≤ 100). Uma vez por (usuário, mensagem, matéria) → 409. A matéria precisa ser visível ao usuário.
- **Post em comunidade (Rede):** `community_id` opcional ao publicar: comunidade **pública** onde o autor é membro ativo e pode publicar (senão 404/403). **A audiência do post não muda** (`visible_posts` e `can_view_post` ficam intactas): a comunidade é rótulo e atalho. O post mostra o selo da comunidade quando ela existe e não foi apagada. O feed "Seguindo" inclui posts de comunidades públicas de que o usuário é membro ativo (ainda passando por `visible_posts`); o "Para você" soma +3 quando o post é de uma dessas comunidades. A busca ganha `type=communities` (só públicas, normalizada sem acento, 10 itens).
- **Busca/descoberta de comunidades** (`GET /communities?scope=discover&q=`): só públicas, não apagadas, nas quais o usuário não é membro nem banido; vazia para quem não participa da rede.

## Desvios do plano geral aprovado (declarados)

- **Sem** mensagem direta (continua não existindo), edição de mensagem, fixar mensagem, discussão em tópico, indicador de digitação, presença, contador de não lidas e notificação push (o app mostra o que há ao abrir; push exige *development build*).
- **Sem** lista de comunidades no perfil público: participação em comunidade é dado privado de quem participa (a Fase 4 tinha adiado "comunidades no perfil").
- **Sem** link ou código de convite: só convite por `username` exato; sem transferência de propriedade como ação própria (promover outro admin e sair).
- **Sem** áudio, vídeo, mensagem de voz ou compartilhamento de questão do usuário: só questão do **banco do catálogo**.
- **Sem** moderação automática por IA e **sem painel**: denúncia, ocultação por 3 denunciantes e script de operador.
- Visibilidade da comunidade imutável depois da criação (decisão minha, explicada acima).
- Menor restrito não envia imagem em canal (decisão minha, a confirmar; ver Definições).
- **Escala:** o `LISTEN/NOTIFY` com releitura por assinante serve para dezenas ou centenas de conectados por canal (ADR 0002); acima disso, Redis ou broker, sem mudar o contrato com o app.

## Review Focus

1. **Controle de acesso por papel e visibilidade:** comunidade privada, canal privado, pedido pendente, banido e não membro não alcançam **nenhuma** rota (detalhe, canais, membros, mensagens, reações, salvar, denunciar, link de arquivo, WebSocket) e recebem 404 idêntico ao de id inexistente. Uma matriz parametrizada percorre todas as rotas × atores (não membro, pendente, banido, member, moderator, admin, menor restrito, bloqueado), no mesmo molde de `tests/post_routes.py` (Tasks 3 a 11).
2. **Escalada de papel:** member não promove a si nem a outro; moderator não bane nem rebaixa admin nem outro moderator; ninguém muda o próprio papel; rebaixar, remover ou banir o último admin → 409; dois admins se rebaixando ao mesmo tempo não deixam a comunidade sem admin (corrida). Testes nas Tasks 4 e 5.
3. **Menores:** só vê e entra em comunidade privada; nunca descobre pública; sem imagem; vira menor → sai das públicas, assume sucessor ou apaga, e suas mensagens somem para os outros nas públicas; convite de pública para menor → 404. Testes nas Tasks 2, 3, 4, 5 e 7.
4. **Paridade:** `can_read_channel`/`can_write_channel` e a legibilidade de mensagem (função pura) = predicados SQL, em todas as combinações (papel, estado, visibilidades, bloqueio, idade). Teste na Task 7.
5. **Arquivos:** anexo só do próprio usuário e não usado; anexo de mensagem legível por quem lê a mensagem (e deixa de ser por quem foi removido, banido ou bloqueado); `in_use` e trava em mensagem, imagem de comunidade e `DELETE /files`; menor restrito com imagem → 403. Testes nas Tasks 3, 7 e 10.
6. **Tempo real:** sem auth, token vencido, assinatura de canal proibido (mesma resposta de inexistente), `revoked` ao ser removido ou banido, limites de conexão e de assinaturas, quadro malformado ou grande, evento só com ids, reconexão e releitura. Testes na Task 9, incluindo um `LISTEN/NOTIFY` real no Postgres.
7. **Entrada hostil:** HTML e `<script>` voltam como texto; corpo de 2001 caracteres, 5 anexos, anexo alheio, `reply_to` de outro canal ou ilegível, `question_id` de matéria própria de outro usuário, menção a quem não lê o canal, código de reação inválido, nome de comunidade de 2 ou 61 caracteres, categoria inválida, busca com `%`/`_`. Testes nas Tasks 3, 7 e 8.
8. **Corridas e duplicidade:** entrar duas vezes, aceitar o mesmo convite duas vezes, convidar duas vezes, reagir duas vezes, salvar a mesma mensagem duas vezes, teto de comunidades criadas sob concorrência, enviar enquanto é banido. Testes nas Tasks 3 a 8 e 10.
9. **Bloqueio:** bloqueados não veem as mensagens um do outro nem se convidam; membros bloqueados somem da lista um do outro; o bloqueado recebe 404 sem pistas. Testes nas Tasks 5, 7 e na matriz.
10. **Rede × comunidade:** publicar em comunidade em que não é membro, privada, apagada ou inexistente é recusado; sair da comunidade não muda a audiência dos posts; apagar a comunidade só some com o selo. Teste na Task 12.

---

## Mapa de arquivos

**Backend (criar):** `core/realtime.py`; `modules/communities/{__init__,models,policy,visibility,schemas,service,members,invitations,channels,messages,reactions,library,events,router,ws}.py`; 1 migration; testes `test_schema_fase5.py`, `test_communities_policy.py`, `test_communities.py`, `test_community_members.py`, `test_invitations.py`, `test_channels.py`, `test_messages.py`, `test_message_parity.py`, `test_reactions.py`, `test_realtime.py`, `test_message_library.py`, `test_message_reports.py`, `test_community_posts.py`, `community_routes.py` (matriz), `ws_client.py` (cliente ASGI de WebSocket).
**Backend (modificar):** `models.py`, `main.py` (rotas e `lifespan` que sobe e derruba o hub), `tests/conftest.py`, `modules/files/service.py` (`in_use`, `_READ_GRANTS`), `modules/materials/{models,schemas}.py` e novo `modules/materials/copy.py` (`origin="message"`, `source_message_id`, cópia comum), `modules/social/{library,models,schemas,service,feed,ranking,search,router}.py` (cópia comum extraída; `community_id`; "Seguindo"; busca), `modules/moderation/{models,service}.py` (`message`), `scripts/reports.py`, `modules/users/router.py` (`PATCH /me` chama a saída das públicas), `modules/profiles/policy.py` (se faltar função pura de idade reutilizável).
**Mobile (criar):** `src/api/communities.ts`, `src/api/realtime.ts`; `src/features/comunidades/{CommunityCard,ChannelRow,MemberRow,InvitationRow,MessageBubble,MessageList,MessageComposer,ReactionBar,MentionPicker,CommunityForm,ChannelForm,RoleSheet,RestrictedGroupNotice,routes}.tsx|ts`; `src/app/(tabs)/comunidades/{nova,descobrir,convites}.tsx`, `comunidades/[id]/{index,membros,configurar}.tsx`, `comunidades/[id]/canal/[channelId].tsx`.
**Mobile (modificar):** `src/app/(tabs)/comunidades/index.tsx`, `src/features/rede/{Composer,PostCard,SaveToSubjectSheet}.tsx`, `src/app/(tabs)/rede/busca.tsx`, `src/api/{types,social}.ts`, `src/lib/participation.ts`, `__tests__/placeholders.test.tsx` (Comunidades deixa de ser "Em construção"), `__mocks__`/`jest.setup` (um `WebSocket` falso).
**Docs:** `docs/decisoes/0009-comunidades-papeis-canais-e-tempo-real.md`, `docs/decisoes/0002-tempo-real-postgres.md` (status e contrato final), `docs/decisoes/0005-menores-de-idade.md`, `docs/decisoes/0008-rede-visibilidade-denuncias-e-moderacao.md` (`message` e `community_id`), `docs/decisoes/0003-storage-de-arquivos.md`, `CLAUDE.md`.

---

## Parte A — Backend

### Task 0: Branch e linha de base

- [ ] **Step 1:** `git checkout -b feat/fase-5-comunidades` (a partir da `master`; commitar este plano nela). Subir o Postgres de dev. `pg_dump` do banco `estudos` para o scratchpad.
- [ ] **Step 2:** Linha de base, **em sequência**: `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check .`; depois `cd apps/mobile && npx jest && npx tsc --noEmit`. Esperado: API 1234, mobile 828 testes passando. Anotar no ledger.

---

### Task 1: Esquema da fase 5

**Files:** Create `modules/communities/{__init__,models}.py` e `alembic/versions/<id>_comunidades.py` (`down_revision = "3ac742466ce8"`); modify `models.py`, `modules/social/models.py`, `modules/materials/models.py`, `modules/moderation/models.py`. Test: `tests/test_schema_fase5.py`.

**Interfaces (tabelas; nomes de constraint explícitos):**
- `communities(id, name varchar(60), description varchar(500) nulo, category varchar(12), visibility varchar(7), join_policy varchar(8), image_file_id FK files SET NULL, created_by FK users SET NULL, search_text varchar(200), deleted_at, created_at)`; `ck_communities_visibility` (`public|private`), `ck_communities_join_policy` (`open|approval|invite`), `ck_communities_policy_matches` (privada ⇒ `invite`; pública ⇒ `open` ou `approval`), `ck_communities_category`; índice GIN `ix_communities_search_trgm` (`gin_trgm_ops`) em `search_text`; índice `(visibility, deleted_at)`.
- `community_members(community_id, user_id, role, status, created_at)` PK `(community_id, user_id)`, FKs `CASCADE`; `ck_cm_role` (`admin|moderator|member`), `ck_cm_status` (`active|pending|banned`); índice `(user_id, status)`; índice `(community_id, status, role)`.
- `invitations(id, community_id, inviter_id, invitee_id, status, created_at, responded_at)`; `ck_invitations_status` (`pending|accepted|declined|revoked`); `ck_invitations_not_self`; índice único parcial `uq_invitations_one_pending` em `(community_id, invitee_id)` onde `status = 'pending'`; índice `(invitee_id, status)`.
- `channels(id, community_id, name varchar(40), name_key varchar(40), topic varchar(200) nulo, visibility varchar(7), created_by FK users SET NULL, deleted_at, created_at)`; `ck_channels_visibility`; índice único parcial `uq_channels_name` em `(community_id, name_key)` onde `deleted_at IS NULL`.
- `channel_members(channel_id, user_id, created_at)` PK par, `CASCADE`.
- `messages(id, channel_id, author_id, body Text nulo, reply_to_id FK messages SET NULL, question_id FK questions SET NULL, hidden_at, deleted_at, deleted_by FK users SET NULL, created_at)`; índice `ix_messages_channel_created` em `(channel_id, created_at DESC, id DESC)`.
- `message_attachments(message_id, file_id, position)` PK `(message_id, position)`, `file_id` **único** e FK `files` **sem `CASCADE`** (`NO ACTION`); `message_reactions(message_id, user_id, code)` PK dos três, `ck_reactions_code` (os 6 códigos); `message_mentions(message_id, user_id)` PK par.
- `posts` + `community_id` (FK `communities` SET NULL, nulo), índice `(community_id, created_at DESC)`.
- `materials`: `ck_materials_origin` passa a `own|post|message`; `source_message_id` (FK `messages` SET NULL); `ck_materials_one_source` (não pode ter post **e** mensagem); `ck_materials_message_position` (`source_message_id IS NULL OR source_position IS NOT NULL`); índice único parcial `uq_materials_message_per_subject` em `(user_id, source_message_id, subject_id, source_position)` onde `source_message_id IS NOT NULL`.
- `reports`: `ck_reports_target_type` passa a `post|comment|user|message`.

- [ ] **Step 1: Testes** (`test_schema_fase5.py`): tabelas e colunas existem; os `CHECK` recusam visibilidade, política, categoria, papel, estado, status de convite, convite para si mesmo, código de reação e `target_type` inválidos, e política incoerente com a visibilidade; `test_two_pending_invitations_rejected` e `test_pending_after_decline_allowed` (índice parcial); `test_channel_name_unique_among_live` e `test_deleted_channel_name_reusable`; `test_attachment_file_is_unique` e `test_deleting_file_in_use_by_message_is_blocked` (DELETE da linha de `files` falha) e `test_deleting_user_with_message_attachments_works` (a cascata de usuário apaga mensagens, anexos e arquivos sem erro); `test_deleting_community_cascades_members_and_channels`; `test_deleting_message_nulls_material_source`; `test_materials_cannot_have_two_sources`; `test_materials_origin_message_accepted`; reação duplicada recusada.
- [ ] **Step 2:** FAIL. **Step 3:** modelos, registro em `models.py`, migration escrita à mão e revisada (constraints nomeadas, índices GIN com `gin_trgm_ops`; `downgrade` desfaz tudo na ordem inversa, sem apagar dado de outras tabelas além das novas). **Step 4:** `pytest -q`; `alembic upgrade head`, `downgrade -1`, `upgrade head` no banco de dev com contagens iguais antes e depois; `alembic check`. **Step 5:** `git commit -m "api: esquema das comunidades (membros, canais, mensagens)"`.

---

### Task 2: Regras puras de comunidade

**Files:** Create `modules/communities/policy.py`. Test: `tests/test_communities_policy.py`.

**Interfaces (puras, sem banco; as Definições são a fonte da verdade e a tabela-verdade vira teste):**
- `can_see_community(*, visibility: str, status: str | None, viewer_participates: bool, restricted_minor: bool) -> bool`
- `can_join(*, visibility: str, join_policy: str, status: str | None, viewer_participates: bool, restricted_minor: bool) -> Literal["active", "pending", "deny"]`
- `can_read_channel(*, visibility: str, status: str | None, role: str | None, channel_visibility: str, in_channel: bool, viewer_participates: bool, restricted_minor: bool) -> bool`
- `can_write_channel(...mesmos argumentos) -> bool`
- `can_read_message(*, channel_readable: bool, is_author: bool, hidden: bool, deleted: bool, blocked: bool, community_visibility: str, author_is_adult: bool) -> bool`
- `can_change_role(*, actor_role: str, target_role: str, new_role: str) -> bool` e `can_remove_member(*, actor_role: str, target_role: str) -> bool` (inclui o bloqueio de agir em si mesmo e a hierarquia admin > moderator > member)
- `can_moderate(*, role: str | None) -> bool` (apagar mensagem, gerir canais, convidar, aprovar), `can_administer(*, role: str | None) -> bool`
- `can_send_image(*, restricted_minor: bool) -> bool`; `can_invite(*, inviter_role: str | None, invitee_restricted_minor: bool, community_visibility: str) -> bool`.
- `CATEGORIES`, `REACTION_CODES`, `ROLES` e as constantes de limite (`MAX_OWNED = 10`, `MAX_MEMBERSHIPS = 50`, `MAX_CHANNELS = 20`, `MAX_PENDING_INVITES = 100`, `MAX_MESSAGES_PER_DAY = 500`, `MAX_ATTACHMENTS = 4`, `BODY_MAX = 2000`).

- [ ] **Step 1: Testes** (tabela-verdade completa): `can_see_community` para as combinações de visibilidade × estado de membro × participa × menor (incluindo `banned`, `pending`, não membro de pública que participa, menor em pública → falso, menor membro de privada → verdadeiro); `can_join` (pública `open` → `active`, `approval` → `pending`, privada → `deny`, banido → `deny`, menor → `deny` em pública); leitura e escrita de canal para os 8 atores da Definição (inclui prévia de pública para não membro que participa: lê, não escreve; canal privado só para membro do canal e admin; privada exige membro ativo); `can_read_message` (autor lê a própria oculta; outro não; apagada nunca; bloqueio; pública exige autor adulto; privada não); hierarquia de papéis (member → nada; moderator não toca admin nem moderator; admin muda qualquer um menos a si; nunca o próprio papel); `can_send_image(True)` falso; `can_invite` (member não convida; menor restrito alvo de pública → falso, de privada → verdadeiro).
- [ ] **Step 2:** FAIL. **Step 3:** implementar como funções puras. **Step 4:** `pytest tests/test_communities_policy.py -q`. **Step 5:** `git commit -m "api: regras puras de comunidades, canais e mensagens"`.

---

### Task 3: Comunidades — criar, ler, listar, editar e apagar

**Files:** Create `modules/communities/{schemas,visibility,service,router}.py`; modify `main.py`. Test: `tests/test_communities.py`, `tests/community_routes.py` (matriz inicial).

**Interfaces:**
- `visibility.py`: `COMMUNITY_NOT_FOUND = "Comunidade nao encontrada"`; `async def get_membership(session, community_id, user_id) -> CommunityMember | None`; `async def get_visible_community(session, viewer: User, community_id: UUID) -> tuple[Community, CommunityMember | None]` (404 igual a inexistente, apagada, privada alheia, banido, menor em pública); `def visible_communities(viewer: User) -> ColumnElement[bool]` (SQL equivalente a `can_see_community`).
- `service.py`: `create_community(session, user, data: CommunityIn) -> Community` (cria a comunidade, o membro `admin` ativo e o canal público `Geral`; quem participa da rede cria pública ou privada; **quem não participa** (menor restrito ou adulto sem `username`) cria só **privada**; menor restrito com imagem → 403; limites `MAX_OWNED` e `MAX_MEMBERSHIPS` → 409; imagem: trava `FOR UPDATE` e `in_use()`), `list_mine(session, viewer) -> list[Community]` (membro ativo; pendentes à parte), `discover(session, viewer, q: str | None, cursor) -> Page` (só públicas, não apagadas, sem ser membro ou banido; vazia para quem não participa), `update_community(session, actor, community_id, data)` (admin; **não** muda `visibility`; `join_policy` só entre `open` e `approval` em pública), `delete_community(session, actor, community_id)` (admin; lógico).
- `router.py` (`/communities`): `POST /`, `GET /?scope=mine|discover&q=&cursor=`, `GET /{id}` (detalhe com `my_role`, `my_status`, contagem de membros ativos, canais legíveis), `PATCH /{id}`, `DELETE /{id}` (204). `rate_limit("community", 5, 60)` no `POST`.
- `CommunityOut`: `id, name, description, category, visibility, join_policy, image_file_id` (só quando legível), `member_count`, `my_role`, `my_status`; **nunca** `created_by` de outro usuário, e-mail ou nascimento.

- [ ] **Step 1: Testes:** criar pública `open` (admin ativo e canal `Geral` criados), pública `approval`, privada (política `invite` forçada; pedir outra → 422); nome de 2 e de 61 caracteres, categoria inválida, descrição de 501 → 422; HTML no nome volta como texto; menor restrito cria privada (200) e **não** pública (403) e **não** com imagem (403); usuário sem `username` não cria pública; 11ª comunidade criada → 409 (inclui concorrência com 3 criações simultâneas a partir de 9); detalhe de privada por não membro, por pendente, por banido e por inexistente → 404 **idêntico**; menor em pública → 404; `discover` não lista privada, apagada, banida nem as minhas, e devolve `[]` ao menor; `q` com `%`/`_` é texto e a busca ignora acento; `PATCH` por moderator → 403, por admin → 200, mudar `visibility` → 422, mudar imagem de outro usuário → 404; `DELETE` por admin torna o detalhe 404 para todos; imagem da comunidade legível por quem vê a comunidade e 404 para quem não vê (`_is_visible_community_image` entra em `_READ_GRANTS` e `Community.image_file_id` em `in_use()` **nesta task**); `member_count` não conta pendentes nem banidos; a matriz `community_routes.py` registra as rotas desta task.
- [ ] **Step 2:** FAIL. **Step 3:** implementar; imagem entra em `files.service.in_use()`. **Step 4:** `pytest -q`; `ruff`. **Step 5:** `git commit -m "api: comunidades (criar, ler, descobrir, editar, apagar)"`.

---

### Task 4: Membros — entrar, pedir, aprovar, sair, papéis, remover e banir

**Files:** Create `modules/communities/members.py` e `modules/communities/events.py` (por ora só `message(session, channel_id)`, `changed(session, channel_id)`, `revoke(session, user_id, channel_id)` e `revoke_community(session, user_id, community_id)` com a assinatura final e corpo vazio; a Task 9 os torna reais); modify `router.py`, `modules/users/router.py`. Test: `tests/test_community_members.py`.

**Interfaces:**
- `join(session, viewer, community_id) -> CommunityMember` (`open` → `active`; `approval` → `pending`; repetir devolve o estado atual sem duplicar; privada, banido ou menor → 404; `MAX_MEMBERSHIPS` → 409; `rate_limit("join", 20, 60)`), `leave(session, viewer, community_id)` (último admin → 409), `list_members(session, viewer, community_id, cursor) -> Page` (só ativos; exclui bloqueados nos dois sentidos; só quem vê a comunidade; mostra papel), `list_requests(session, actor, community_id)` (moderador ou admin), `answer_request(session, actor, community_id, user_id, accept: bool)`, `change_role(session, actor, community_id, user_id, role)`, `remove_member(session, actor, community_id, user_id)`, `ban(session, actor, community_id, user_id)`, `unban(...)` (admin).
- `activate_member(session, community_id, user_id, role: str = "member") -> CommunityMember`: único ponto que cria ou reativa um vínculo `active` (confere `MAX_MEMBERSHIPS` → 409; reaproveita a linha de quem saiu ou foi removido; recusa banido); usado por `join` aberto, `answer_request(accept=True)` e pelo aceite de convite da Task 5. `remove_member` e `ban` chamam `events.revoke_community`.
- **Último admin sob corrida:** `change_role`, `remove_member`, `ban` e `leave` travam as linhas de admin da comunidade (`FOR UPDATE` ordenado por `user_id`) antes de contar admins ativos.
- `leave_public_communities(session, user) -> None`: tudo o que a Definição "quem vira menor restrito" manda (sai das públicas, descarta pedidos e convites pendentes de públicas, assume sucessor ou apaga a comunidade); chamada por `PATCH /me` na mesma transação, no ponto onde hoje se apagam os seguimentos.
- Rotas: `POST /communities/{id}/join`, `DELETE /communities/{id}/membership` (sair), `GET /communities/{id}/members`, `GET /communities/{id}/requests`, `PUT /communities/{id}/requests/{user_id}` (`{accept: bool}`), `PUT /communities/{id}/members/{user_id}/role` (`{role}`), `DELETE /communities/{id}/members/{user_id}` (remover), `PUT|DELETE /communities/{id}/bans/{user_id}`.

- [ ] **Step 1: Testes:** entrar em pública `open` → membro ativo; em `approval` → `pending` (o pendente é só um não membro de pública: lê a prévia dos canais públicos e não escreve; nada a mais); aprovar e recusar; entrar duas vezes e aprovar duas vezes sem duplicar (corrida com 3 requisições); privada → 404 mesmo com o id certo; banido tenta entrar → 404; **escalada:** member muda papel → 403; moderator muda papel de admin/moderator → 403; moderator remove/bane member → 200, admin/moderator → 403; ninguém muda o próprio papel (422); admin promove e rebaixa; **último admin:** rebaixar, remover, banir e sair → 409 com a mesma mensagem; dois admins se rebaixando ao mesmo tempo (duas requisições concorrentes) deixam um admin; sair e voltar em pública; removido pode voltar em pública `open`, banido não; admin desbana; lista de membros: mostra só os campos permitidos, esconde bloqueados e pendentes e banidos; `PATCH /me` com data de menor numa pública: sai, descarta pedido pendente, assume o sucessor adulto mais antigo (moderador antes de member), e sem sucessor a comunidade some; **nas privadas nada muda**; mesma saída ao **apagar** a data; membro que perde o `username` continua membro.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: membros das comunidades, papeis, pedidos e banimento"`.

---

### Task 5: Convites

**Files:** Create `modules/communities/invitations.py`; modify `router.py`. Test: `tests/test_invitations.py`.

**Interfaces:** `invite(session, actor, community_id, username: str) -> Invitation` (moderador ou admin; `username` normalizado; `policy.can_invite`; alvo inexistente, sem `username`, bloqueado em qualquer sentido, já membro ativo ou banido → **o mesmo 404**; menor restrito alvo de pública → o mesmo 404; ≤ 100 pendentes → 409; convite pendente repetido devolve o existente; `rate_limit("invite", 20, 60)`), `list_mine(session, viewer) -> list[InvitationOut]` (pendentes, com nome da comunidade e `@` de quem convidou; **nunca** de comunidade apagada), `respond(session, viewer, invitation_id, accept: bool)` (aceitar → `member` ativo, respeitando `MAX_MEMBERSHIPS`; aceitar duas vezes → 409; só o convidado), `revoke(session, actor, invitation_id)` (quem convidou ou admin). Rotas: `POST /communities/{id}/invitations` (`{username}`), `GET /invitations`, `PUT /invitations/{id}` (`{accept}`), `DELETE /invitations/{id}`.

- [ ] **Step 1: Testes:** convite por `username` exato; maiúsculas e espaços normalizados; 404 idêntico para inexistente, bloqueado e sem `username`; member convida → 403; aceitar vira membro ativo e some da lista; recusar não cria vínculo; aceitar duas vezes (concorrência) → um 200 e um 409; convite revogado não pode ser aceito (404); outro usuário não vê nem responde o convite alheio (404); **menor restrito** recebe convite de privada (e aceita) e **não** de pública; menor restrito que administra privada convida por `username`; 101º pendente → 409; convite para comunidade apagada → 404; o convidado bloqueado depois não aceita (404).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: convites para comunidades"`.

---

### Task 6: Canais e membros de canal privado

**Files:** Create `modules/communities/channels.py`; modify `router.py`, `visibility.py`. Test: `tests/test_channels.py`.

**Interfaces:**
- `visibility.py`: `CHANNEL_NOT_FOUND = "Canal nao encontrado"`; `async def get_readable_channel(session, viewer: User, channel_id: UUID) -> tuple[Channel, Community, CommunityMember | None]` (404 uniforme: canal ou comunidade inexistente/apagado, sem permissão); `def readable_channels(viewer: User) -> ColumnElement[bool]` (SQL equivalente a `can_read_channel`).
- `channels.py`: `list_channels(session, viewer, community_id) -> list[Channel]` (só os legíveis), `create_channel(session, actor, community_id, data: ChannelIn)` (moderador ou admin; ≤ 20 → 409; nome 1 a 40 e único entre os vivos, sem acento e sem caixa; privado exige lista inicial de membros que sejam membros ativos da comunidade), `update_channel(...)` (nome, tópico; **trocar a visibilidade de pública para privada** só com a lista de membros; privada para pública vale), `delete_channel(...)` (lógico; só admin; o `Geral` não apaga se for o único), `add_channel_member`, `remove_channel_member` (moderador ou admin; o alvo precisa ser membro ativo da comunidade).
- Rotas: `GET /communities/{id}/channels`, `POST /communities/{id}/channels`, `PATCH /channels/{id}`, `DELETE /channels/{id}`, `GET /channels/{id}/members`, `PUT|DELETE /channels/{id}/members/{user_id}`.
- Efeito colateral: tirar alguém de um canal privado, remover ou banir um membro e rebaixar um admin que só lia por ser admin **emite `revoked`** (Task 9 liga o envio; esta task só chama `events.revoke(session, user_id, channel_id)`; o `events.py` com corpo vazio nasceu na Task 4).

- [ ] **Step 1: Testes:** canal público: todo membro ativo lê; privado: só membro do canal e admin; moderador que não é membro do canal privado **não** lê (404); prévia de pública: não membro lê canal público e **não** lê o privado; privada: não membro 404; `Geral` criado na Task 3; 21º canal → 409; nome duplicado (acento e caixa) → 409 e reutilizável depois de apagado; moderator cria (200), member → 403; adicionar à força quem não é membro ativo → 404; remover do canal privado faz o canal sumir para ele; corrida: dois `create_channel` simultâneos no 20º → um 409; **paridade preliminar** `readable_channels` × `can_read_channel` nos 8 atores; matriz `community_routes.py` ganha as rotas de canal.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: canais das comunidades e membros de canal privado"`.

---

### Task 7: Mensagens — enviar, listar, apagar (SQL = função pura)

**Files:** Create `modules/communities/messages.py`; modify `visibility.py`, `schemas.py`, `router.py`, `modules/files/service.py` (`in_use`, `_READ_GRANTS`). Test: `tests/test_messages.py`, `tests/test_message_parity.py`.

**Interfaces:**
- `visibility.py`: `MESSAGE_NOT_FOUND = "Mensagem nao encontrada"`; `def readable_messages(viewer: User) -> ColumnElement[bool]` (SQL de `can_read_message`: canal legível, não apagada, autor ou (não oculta, sem bloqueio em nenhum sentido, privada ou autor adulto)); `async def get_readable_message(session, viewer, message_id) -> Message` (404 uniforme).
- `messages.py`: `send_message(session, storage, user, channel_id, data: MessageIn) -> MessageOut` (`policy.can_write_channel`; corpo normalizado como texto puro e ≤ 2000; precisa de corpo, anexo ou questão; ≤ 4 anexos **do próprio usuário, não usados**, travados `FOR UPDATE` e conferidos com `in_use()`; menor restrito só PDF; `reply_to_id` precisa ser legível e do mesmo canal; `question_id` só do catálogo; menções extraídas por `USERNAME_RE` de `@token`, ≤ 10, só membros que leem o canal; ≤ 500 por 24 h → 429; `rate_limit("message", 30, 60)`; emite `events.message(session, channel_id)` na mesma transação), `list_messages(session, viewer, channel_id, cursor: str | None) -> MessagePage` (30 por página, mais novas primeiro, cursor opaco `(created_at, id)` de `core/pagination.py`, **sem N+1**: autores, anexos, reações, menções e `reply_to` em lote), `delete_message(session, actor, message_id)` (autor limpa o corpo; moderador ou admin da comunidade guarda `deleted_by` e o corpo; ambos emitem evento).
- `MessageOut`: `id, channel_id, author {id, username, display_name, avatar_file_id?}, body, created_at, attachments [{file_id, mime, position}], reply_to ({id, author_username, excerpt ≤ 120} ou {unavailable: true} ou null), question ({id, statement, subject_name} **sem gabarito**) ou null, mentions [{user_id, username}], mentions_me, reactions {code: count}, my_reactions [code], status` (`"ok"` ou `"em_analise"` para o autor com mensagem oculta).
- `files.service`: `in_use()` ganha `MessageAttachment`; `_READ_GRANTS` ganha `_is_readable_message_attachment` (anexo de mensagem que `readable_messages(viewer)` libera). A imagem da comunidade já entrou na Task 3.
- Rotas: `POST /channels/{id}/messages` (`MessageIn {body?, attachment_file_ids[], reply_to_id?, question_id?}`), `GET /channels/{id}/messages?cursor=`, `DELETE /messages/{id}` (204).

- [ ] **Step 1: Testes** (`test_messages.py`): enviar texto, resposta, anexo (PDF e imagem), questão do catálogo; corpo de 2001, 5 anexos, anexo alheio, anexo já usado, `reply_to` de outro canal, `reply_to` ilegível, `question_id` de matéria própria de outro usuário, menção a quem não lê o canal (ignorada, sem erro) e a quem lê (aparece; `mentions_me` verdadeiro só para o citado) → conforme a Definição; HTML e `<script>` voltam como texto; mensagem sem nada → 422; **menor restrito:** envia texto e PDF, **imagem → 403**; **não membro** de pública lê a prévia e **não** envia (403); pendente, banido e não membro de privada → 404 para ler e escrever; paginação por cursor (cursor inválido → 422; estabilidade com 61 mensagens; sem repetir nem pular); apagar o próprio limpa o corpo e some da lista dos outros; moderator apaga a de outro member (corpo guardado), member apaga a de outro → 403 (visível) e a de canal que não lê → 404; **bloqueio:** as mensagens somem nos dois sentidos e uma resposta ao alvo oculto vira `{unavailable: true}`; mensagem oculta por moderação aparece para o autor como `em_analise` e some para os outros; autor que virou menor: some das **públicas** para os outros, continua nas **privadas**; teto de 500 por 24 h (semear no banco e enviar a 501ª) → 429; **arquivo:** `GET /files/{id}` de anexo é legível por quem lê a mensagem e 404 para quem foi removido ou banido, para bloqueado e para mensagem apagada ou oculta; `DELETE /files/{id}` de anexo em uso → 409; anexo enviado em duas mensagens ao mesmo tempo → um 409; número de consultas de `list_messages` igual com 5 e com 50 mensagens (`tests/queries.py`).
- [ ] **Step 2: Paridade** (`test_message_parity.py`): gerar todas as combinações de (visibilidade da comunidade × política × estado e papel do visitante × canal público/privado × é do canal × participa × menor × autor é o visitante × oculta × apagada × bloqueio × autor adulto) com dados reais no banco, e afirmar que `readable_channels`/`readable_messages` (SQL) e `can_read_channel`/`can_read_message` (puras) respondem igual em **todas**; incluir uma mutação deliberada no SQL (remover a cláusula de bloqueio) e afirmar que a paridade quebra.
- [ ] **Step 3:** FAIL. **Step 4:** implementar; registrar as rotas na matriz `community_routes.py` (`GET`/`POST` de mensagens, `DELETE` de mensagem, link e conteúdo de arquivo de anexo). **Step 5:** `pytest -q`; `ruff`. **Step 6:** `git commit -m "api: mensagens dos canais com leitura unica (SQL = funcao pura)"`.

---

### Task 8: Reações

**Files:** Create `modules/communities/reactions.py`; modify `router.py`. Test: `tests/test_reactions.py`.

**Interfaces:** `react(session, viewer, message_id, code) -> dict[str, int]` (precisa **ler** a mensagem; código inválido → 422; repetir é idempotente; emite evento; `rate_limit("reaction", 60, 60)`), `unreact(session, viewer, message_id, code)` (idempotente; mensagem ilegível → 404). Rotas: `PUT /messages/{id}/reactions/{code}` e `DELETE /messages/{id}/reactions/{code}`; ambas devolvem `{reactions, my_reactions}`.

- [ ] **Step 1: Testes:** reagir, repetir (mesma contagem), trocar de código (as duas ficam), remover; código `💥` → 422; não membro de privada, banido e bloqueado → 404; mensagem apagada ou oculta → 404; a contagem é só agregada e **não revela quem reagiu**; corrida de duas reações idênticas → uma linha; menor restrito reage em privada (200); matriz ganha as rotas.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: reacoes nas mensagens"`.

---

### Task 9: Tempo real (WebSocket, LISTEN/NOTIFY, revogação)

**Files:** Create `core/realtime.py`, `modules/communities/ws.py`, `tests/ws_client.py`; modify `modules/communities/events.py` (passa de corpo vazio a real; as Tasks 4, 6, 7 e 8 **já** chamam `events.*`, esta task só acrescenta a chamada onde faltar), `main.py` (`lifespan` que sobe e derruba o hub). Test: `tests/test_realtime.py`.

**Interfaces:**
- `core/realtime.py`: `class Hub` com `async start(dsn: str)` (uma conexão asyncpg dedicada fazendo `LISTEN estudos_events`; reconecta com espera crescente), `async stop()`, `subscribe(connection, channel_id)`, `unsubscribe(...)`, `drop_user_channel(user_id, channel_id)` e `dispatch(payload: dict)` (entrega `event` ou `revoked` às conexões assinadas **neste processo**); `hub` único do módulo; `def dsn_from(database_url: str) -> str` (troca `postgresql+asyncpg://` por `postgresql://`).
- `events.py`: `async def message(session, channel_id)`, `async def changed(session, channel_id)`, `async def revoke(session, user_id, channel_id)`, `async def revoke_community(session, user_id, community_id)` (um `revoke` por canal vivo da comunidade, ≤ 20): todas executam `SELECT pg_notify('estudos_events', :payload)` **na sessão da escrita**, com JSON de ids e menos de 200 bytes (`{"k":"event"|"revoke","ch":"<uuid>","u":"<uuid>?"}`).
- `ws.py`: `@router.websocket("/ws")`: exige `auth` em 10 s; valida com `decode_access_token`; ≤ 5 conexões por usuário; `subscribe` usa `get_readable_channel` numa sessão curta e responde `subscribed` ou `error/not_found` (idêntico para inexistente e proibido); ≤ 20 assinaturas; quadro > 4 KB, não JSON ou tipo desconhecido → fecha 4400; fecha em 4401 no vencimento do token.
- `tests/ws_client.py`: `class WsClient` que fala com `app` direto pelo protocolo ASGI (`scope["type"] = "websocket"`, filas de `receive`/`send`), com `send_json`, `receive_json(timeout)`, `close` e o código de fechamento; o hub dos testes recebe um **ouvinte injetável** para a maioria dos casos e um teste usa o `LISTEN` real.

- [ ] **Step 1: Testes:** sem `auth` em 10 s → 4401; token inválido ou vencido → 4401; depois de `auth`, `subscribe` de canal legível → `subscribed`; de canal privado alheio e de id inexistente → `error/not_found` **idênticos** (mesmo JSON); a 21ª assinatura → erro; 6ª conexão do usuário → recusada; quadro de 5 KB → 4400; JSON inválido → 4400; **enviar mensagem por REST entrega `event` só aos assinantes daquele canal** (nunca a outro canal) e o quadro contém **apenas** `type` e `channel_id`; reação e exclusão também entregam `event`; remover, banir ou tirar do canal privado entrega `revoked` e **para** os eventos seguintes; reconectar e reassinar funciona; `LISTEN/NOTIFY` real: duas conexões asyncpg no Postgres de teste, um `pg_notify` numa transação **só chega depois do commit** e **não** chega se a transação der rollback; o payload cabe em 8 kB; derrubar a conexão de `LISTEN` e vê-la reconectar; `lifespan` sobe e derruba o hub sem vazar tarefas.
- [ ] **Step 2:** FAIL. **Step 3:** implementar; `main.py` ganha `lifespan` (hoje não há). **Step 4:** `pytest -q` (inclusive `test_commit_before_response.py`). **Step 5:** `git commit -m "api: tempo real dos canais (websocket com listen/notify)"`.

---

### Task 10: Salvar mensagem na matéria

**Files:** Create `modules/communities/library.py`, `modules/materials/copy.py`; modify `modules/social/library.py` (usa a cópia comum), `modules/materials/{models,schemas}.py`, `router.py`. Test: `tests/test_message_library.py`; os testes de `test_save_to_subject.py` continuam passando **sem mudança**.

**Interfaces:**
- `materials/copy.py`: `async def copy_files_to_materials(session, storage, viewer: User, originals: list[File], common: dict, text_if_none: str | None) -> list[Material]` (a lógica que hoje vive em `social/library.save_to_subject`: copia bytes com chave nova, passa por `strip_image_metadata`, tudo ou nada, compensação no storage); `social/library.save_to_subject` passa a chamá-la.
- `communities/library.py`: `async def save_message_to_subject(session, storage, viewer, message_id, subject_id) -> list[Material]` (`get_readable_message` primeiro, depois `get_visible_subject`; repetir → 409 `"Esta mensagem ja esta nesta materia"`; `origin="message"`, `source_message_id`, `source_label="@autor · #canal"` truncado em 100; nota com texto, e com o **enunciado** da questão **sem gabarito**).
- Rota: `POST /messages/{id}/save-to-subject` (`{subject_id}`), com `rate_limit("save_post", 30, 60)` compartilhado.
- `MaterialOut` ganha `origin="message"` e `source_label`; a biblioteca mostra a origem como já faz para post.

- [ ] **Step 1: Testes:** salvar PDF de um canal vira material `pdf` com arquivo **novo** do usuário; apagar a mensagem original e o arquivo original não afeta a cópia; mensagem só de texto vira nota; mensagem com questão → nota com enunciado e **sem** `correct_index`; imagem passa por `strip_image_metadata`; repetir → 409 (inclui duas requisições simultâneas: um 200, um 409, **sem bytes órfãos**); matéria de outro usuário → 404; mensagem de canal que não lê, apagada, oculta, de bloqueado ou de quem foi banido → 404 (a permissão é checada **no momento** de salvar; depois de salvar, perder acesso não apaga a cópia); falha do storage no meio desfaz o banco e apaga os bytes escritos; `test_save_to_subject.py` inalterado e verde; consultas constantes por mensagem.
- [ ] **Step 2:** FAIL. **Step 3:** extrair `copy.py` (refatoração com a suíte atual verde **antes** de acrescentar o caso de mensagem), implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: salvar mensagem de canal na materia (copia de anexos compartilhada)"`.

---

### Task 11: Denúncias de mensagem e moderação por papel

**Files:** Modify `modules/moderation/{models,service}.py`, `scripts/reports.py`, `modules/communities/{messages,router}.py`. Test: `tests/test_message_reports.py`; ajustar `tests/test_reports.py` se a lista de alvos estiver fixa.

**Interfaces:** `moderation.service` aceita `target_type="message"`: `_CONTENT` ganha `Message`; `_visible_author` usa `get_readable_message`; 3 denunciantes distintos ocultam (`hidden_at`, mesmo limiar e mesma trava); denunciar a própria mensagem → 422; `scripts/reports.py list|hide|restore|dismiss` passam a aceitar `message` (e `list` mostra comunidade e canal). Moderação **por papel** (apagar mensagem por moderador/admin) já vive na Task 7; esta task só a cobre com os testes de papel abaixo.

- [ ] **Step 1: Testes:** denunciar mensagem legível → 200; repetir não duplica; ilegível (privada alheia, banido, bloqueado) → 404; a própria → 422; 3 denunciantes distintos ocultam e a mensagem some para os outros e fica `em_analise` para o autor, **anexo de mensagem oculta não é legível**; 3 denúncias do mesmo usuário não ocultam; `restore` devolve; `dismiss` desliga a ocultação automática daquele alvo (igual aos posts); `scripts/reports.py` lista `message` com comunidade e canal e executa `hide`/`restore`; **papel:** moderator apaga mensagem de member, de outro moderator e de admin (a mensagem é apagada, o autor mantém o papel), member não; apagar mensagem de canal em que o moderator não lê (privado) → 404.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: denuncia de mensagens e moderacao por papel"`.

---

### Task 12: Posts em comunidade (Rede)

**Files:** Modify `modules/social/{models,schemas,service,feed,ranking,search,router}.py`. Test: `tests/test_community_posts.py`; os testes de feed, paridade e visibilidade da Fase 4 continuam verdes **sem mudança**.

**Interfaces:** `PostIn` ganha `community_id: UUID | None`; `PostOut` ganha `community: {id, name} | None` (só quando a comunidade existe, não foi apagada e **é pública**); `create_post` valida: comunidade **pública**, não apagada, autor membro `active` e `can_publish` (senão 404 para inexistente, privada, apagada ou onde não é membro; 403 para quem não pode publicar); `FeedCandidate` ganha `community_member: bool` e `rank()` soma +3 (função pura, teste); `following_feed` inclui `Post.community_id IN (comunidades públicas em que sou membro ativo)` **além** da regra atual, **ainda sob `visible_posts`**; `search` ganha `type=communities` (só públicas e não apagadas, normalizada sem acento, 10 itens, `rate_limit("search")` já existente) com `CommunityHit {id, name, category, member_count}`.

- [ ] **Step 1: Testes:** publicar com `community_id` válido; de comunidade em que **não** é membro, privada, apagada, inexistente → 404 (igual); menor restrito não publica (403, regra da Fase 4); sair da comunidade **não** muda quem vê o post (paridade `can_view_post` × `visible_posts` continua verde, e o teste de 936 combinações é executado sem alteração); apagar a comunidade tira o selo e mantém o post; post de comunidade de outra pessoa aparece no "Seguindo" de quem é membro, **não** aparece para quem não segue o autor nem é membro, e um post de perfil `private` **não** aparece por ser da comunidade; `rank()` soma +3; busca de comunidades acha "Função" por `funcao`, ignora privada e apagada, trata `%`/`_` como texto; `GET /posts/{id}` e o feed não vazam privada (o selo só traz comunidade pública); número de consultas do feed igual com 5 e com 20 posts.
- [ ] **Step 2:** FAIL. **Step 3:** implementar; **não** alterar `visible_posts` nem `can_view_post`. **Step 4:** `pytest -q`. **Step 5:** `git commit -m "api: posts em comunidade, seguindo e busca de comunidades"`.

---

## Parte B — Mobile

### Task 13: Camada de API, tempo real e componentes base

**Files:** Create `src/api/{communities,realtime}.ts`, `src/features/comunidades/{CommunityCard,ChannelRow,MemberRow,InvitationRow,RestrictedGroupNotice,routes}.tsx|ts`; modify `src/api/types.ts`, `src/lib/participation.ts`; add um `WebSocket` falso em `__mocks__` ou no `jest.setup`. Test: `__tests__/comunidades-ui.test.tsx`, `__tests__/realtime.test.tsx`.

**Interfaces:**
- `types.ts`: espelha os schemas (`CommunityOut`, `ChannelOut`, `MemberOut`, `InvitationOut`, `MessageOut`, `MessagePage`, `Role`, `ReactionCode`…).
- `communities.ts` (chaves `["communities", …]`): `useCommunities(scope)` (`mine` | `discover` com `q`, `useInfiniteQuery`), `useCommunity(id)`, `useChannels(id)`, `useMembers(id)`, `useRequests(id)`, `useInvitations()`; mutações `useCreateCommunity`, `useUpdateCommunity`, `useDeleteCommunity`, `useJoin`, `useLeave`, `useAnswerRequest`, `useChangeRole`, `useRemoveMember`, `useBan`/`useUnban`, `useInvite`, `useRespondInvitation`, `useCreateChannel`, `useUpdateChannel`, `useDeleteChannel`, `useChannelMember`. Todas invalidam só o que muda.
- `realtime.ts`: `useChannelLive(channelId)`: abre `WebSocket` em `EXPO_PUBLIC_API_URL` trocando `http` por `ws` + `/ws`, envia `auth` com o token atual (`getAccessToken` do `client.ts`, **nunca** na URL), assina o canal, e ao receber `event` ou ao reconectar **invalida e relê a primeira página** de mensagens com *debounce* de 300 ms; ao receber `revoked` invalida a comunidade e navega para fora do canal; reconecta com espera 1, 2, 4… até 30 s, renova o token no 4401; se não há conexão, **polling de 10 s** enquanto a tela está em foco; fecha ao sair da tela. Devolve `{ status: "live" | "reconnecting" | "polling" }` para o rótulo discreto da tela.
- `CommunityCard({ community, onOpen })`: nome, categoria, selo "Privada"/"Pública", papel, número de membros; `ChannelRow`; `MemberRow` (avatar, nome, `@username`, selo do papel); `InvitationRow({ onAccept, onDecline })`; `RestrictedGroupNotice`: aparece quando o usuário é menor restrito ou não tem `username` e explica o que ele pode (só comunidades privadas por convite; sem imagem), nunca promete o que o app não faz.
- `participation.ts`: `canCreatePublicCommunity(me)`, `canSendImage(me)`, `canDiscover(me)` (espelham `policy`).

- [ ] **Step 1: Testes:** `CommunityCard` mostra nome, selo e papel com texto (não só cor); `<script>` no nome aparece como texto; `RestrictedGroupNotice` aparece para menor e para quem não tem `username` e some para adulto com `username`; `canSendImage(menor)` falso; **`useChannelLive`** (WebSocket falso): envia `auth` antes de qualquer outra coisa e o token **não** está na URL; ao `event` relê a primeira página uma vez mesmo com 5 eventos em 300 ms; `revoked` navega para fora; queda → reconecta com espera crescente; 4401 renova o token e reconecta; sem WebSocket → polling de 10 s e `status="polling"`; fecha ao desmontar.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (temas claro e escuro). **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: camada de api das comunidades, tempo real e componentes base"`.

---

### Task 14: Aba Comunidades — lista, convites e criar

**Files:** Modify `src/app/(tabs)/comunidades/index.tsx`, `__tests__/placeholders.test.tsx`; create `comunidades/{nova,convites}.tsx`, `src/features/comunidades/CommunityForm.tsx`, `ui/FAB` reaproveitado. Test: `__tests__/comunidades-lista.test.tsx`.

**Interfaces:** `index`: cartões das comunidades de que o usuário participa, faixa "Você tem N convites" (leva a `convites`), entrada "Descobrir comunidades" (só para quem participa da rede), `FAB` "Criar" (`nova`); estados de carregamento, vazio (com texto e ação reais: "Criar" e "Descobrir") e erro com "Tentar de novo". `nova`: duas opções, **Comunidade** (nome, descrição, categoria, pública/privada, política de entrada, imagem opcional) e **Grupo de estudos** (atalho: privada, política `invite`, mesmo formulário simplificado); menor restrito só vê "Grupo de estudos" e o aviso; sem imagem para menor; erro 409 (limite) com mensagem honesta. `convites`: lista com aceitar e recusar.

- [ ] **Step 1: Testes:** lista com comunidades; vazio com as duas ações; faixa de convites com contagem; criar comunidade pública chama `POST /communities` com os campos e navega para a nova; menor restrito: sem a opção pública e sem seletor de imagem, com o aviso; erro 409 mostra o texto do limite; aceitar e recusar convite atualizam a lista; `placeholders.test.tsx` deixa de exigir "Em construção" para Comunidades (e continua exigindo para IA).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: lista de comunidades, convites e criacao"`.

---

### Task 15: Comunidade — canais, entrar e membros

**Files:** Create `comunidades/[id]/index.tsx`, `comunidades/[id]/membros.tsx`. Test: `__tests__/comunidade-tela.test.tsx`.

**Interfaces:** `[id]/index`: cabeçalho (nome, descrição, categoria, selo, número de membros), botão conforme o estado (`Entrar` / `Pedir para entrar` / `Pedido enviado` / `Sair`; **nenhum** botão que a API não permitiria), lista de canais legíveis (cada um leva ao canal), e, para moderador e admin, atalho "Configurar" (Task 18); o 404 mostra "Comunidade não encontrada" (inclusive quando o cache ainda tem dado, lição da Fase 4: o 404 vence o cache). `membros`: lista paginada com selo do papel; menu por membro **só** com as ações que o papel do usuário permite (remover e banir para moderador sobre `member`; mudar papel para admin), com confirmação de dois toques em ações destrutivas.

- [ ] **Step 1: Testes:** cada estado do botão chama a rota certa; pública `approval` mostra "Pedir para entrar" e depois "Pedido enviado"; prévia (não membro lê canais públicos mas vê o aviso "Entre para participar"); 404 limpa o cache e mostra o estado "não encontrada"; membros: menu de `member` não mostra remover; menu de moderador mostra remover para `member` e **não** para admin; banir pede confirmação; mudar papel só para admin; menor restrito não vê a opção de convidar em comunidade pública.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: tela da comunidade, entrada e membros"`.

---

### Task 16: Canal — mensagens ao vivo, resposta e reações

**Files:** Create `src/features/comunidades/{MessageBubble,MessageList,MessageComposer,ReactionBar}.tsx`, `comunidades/[id]/canal/[channelId].tsx`. Test: `__tests__/canal-tela.test.tsx`.

**Interfaces:** `canal/[channelId]`: lista invertida (`FlatList inverted`) com mais novas embaixo, carrega mais antigas ao rolar para cima (`useInfiniteQuery` por cursor, deduplicação por `id`), `useChannelLive`, rótulo discreto do estado ("Ao vivo", "Reconectando…", "Atualizando a cada 10 s"). `MessageBubble`: autor, texto puro, hora, `reply_to` (ou "mensagem original indisponível"), reações, destaque quando `mentions_me`, rótulo "Em análise" para o autor. `MessageComposer`: campo de texto (≤ 2000, contador), enviar, "responder a…" com cancelar; **desabilitado com o motivo** quando o usuário só lê (prévia) ou não é membro. `ReactionBar`: os 6 códigos como ícones com rótulo acessível e contagem; toque alterna a própria reação com atualização otimista e reconciliação ao falhar. Envio otimista: a mensagem aparece "enviando" e é trocada pela do servidor; falha mostra "Não enviada. Tentar de novo".

- [ ] **Step 1: Testes:** carrega a primeira página e mostra mais novas embaixo; rolar carrega a página seguinte sem repetir; evento do WebSocket relê a primeira página e mostra a mensagem nova sem duplicar a otimista; enviar texto chama `POST` e limpa o campo; falha mostra "Tentar de novo" e preserva o texto; responder mostra a citação; resposta a mensagem indisponível mostra o texto certo; reação alterna e reconcilia em erro; `mentions_me` destaca; autor vê "Em análise"; prévia desabilita o composer com o motivo; `revoked` sai do canal; polling quando o WebSocket cai; `<script>` é texto; a lista **não** usa `onLayout` em Fragment (teste do aviso do React, como em `rede-lista-layout.test.tsx`).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: canal com mensagens ao vivo, resposta e reacoes"`.

---

### Task 17: Anexos, questão, menções, salvar na matéria e denunciar

**Files:** Create `src/features/comunidades/MentionPicker.tsx`; modify `MessageComposer`, `MessageBubble`, `src/features/rede/{SaveToSubjectSheet,AttachmentGallery}.tsx`. Test: `__tests__/canal-recursos.test.tsx`.

**Interfaces:** `MessageComposer` ganha: anexos (reaproveita `useAttachments`, com o mesmo cuidado de órfãos: `DELETE /files/{id}` ao remover ou cancelar), **menor restrito sem opção de imagem** (só PDF; o seletor não oferece foto), "Compartilhar questão" (busca no catálogo reaproveitando `useSearch(type="questions")`, e envia `question_id`), `MentionPicker` (digitar `@` abre a lista de membros que leem o canal, filtrada por prefixo, inserindo `@username`). `MessageBubble` mostra anexos pela `AttachmentGallery` (toque abre inteira), o cartão da questão com "Resolver" (abre `/sessao` com a fila de uma questão, como a busca da Rede) **sem gabarito**, e o menu da mensagem: **Responder**, **Reagir**, **Salvar na matéria** (`SaveToSubjectSheet` generalizado: `source: { type: "post" | "message", id }`, com a mesma mensagem de 409), **Denunciar** (`ReportForm` existente), **Bloquear @autor** (`BlockPanel` existente, só de outra pessoa), **Apagar** (autor, moderador e admin; confirmação de dois toques).

- [ ] **Step 1: Testes:** anexar PDF e enviar; imagem para adulto; **menor não vê opção de imagem**; remover o anexo antes de enviar chama `DELETE /files/{id}`; compartilhar questão envia `question_id` e a bolha mostra o enunciado e "Resolver" que abre a sessão; menção: `@ma` lista só membros que leem o canal e insere `@maria`; salvar na matéria chama a rota de mensagem e mostra "Salvo em <matéria>" e "Já salvo nesta matéria" no 409 (e o `SaveToSubjectSheet` de post continua passando nos testes atuais); denunciar usa o `ReportForm` com `target_type="message"`; bloquear o autor some as mensagens dele; apagar pede confirmação, e só aparece para quem pode; o menu de mensagem alheia não oferece "Apagar" para `member`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: anexos, questao, mencoes, salvar e denunciar nos canais"`.

---

### Task 18: Administração da comunidade

**Files:** Create `comunidades/[id]/configurar.tsx`, `src/features/comunidades/{ChannelForm,RoleSheet}.tsx`. Test: `__tests__/comunidade-admin.test.tsx`.

**Interfaces:** `configurar` (só moderador e admin; o resto vê o estado "não encontrada"): editar nome, descrição, categoria, política de entrada (`open`/`approval` em pública) e imagem (**visibilidade não editável**, com o motivo em texto); **pedidos de entrada** (aceitar/recusar); **convidar por `username`** (campo, erro 404 genérico "Não foi possível convidar esse usuário", limite 409); convites pendentes com "Revogar"; **canais** (criar com nome, tópico, público/privado e membros; editar; apagar só admin, dois toques); **membros de canal privado**; **banidos** (desbanir, só admin); **Sair da comunidade** (último admin → mostra a mensagem do 409 e a ação "Promover outro administrador" que abre `RoleSheet`); **Apagar comunidade** (só admin, dois toques com o nome digitado). Nenhum controle aparece para quem a API recusaria.

- [ ] **Step 1: Testes:** moderador vê pedidos, convites e canais mas **não** vê "Apagar comunidade" nem papéis; admin vê tudo; editar chama `PATCH` sem enviar `visibility`; convidar chama a rota e mostra o erro genérico; criar canal privado envia os membros escolhidos; apagar canal e comunidade pedem confirmação; último admin ao sair vê o texto do 409 e o atalho para promover; desbanir só para admin; um `member` que abre a rota por link vê "não encontrada".
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: administracao da comunidade (pedidos, convites, canais, banidos)"`.

---

### Task 19: Descobrir e integração com a Rede

**Files:** Create `comunidades/descobrir.tsx`; modify `src/features/rede/{Composer,PostCard}.tsx`, `src/app/(tabs)/rede/busca.tsx`, `src/api/social.ts`, `src/features/rede/routes.ts`. Test: `__tests__/comunidades-rede.test.tsx`.

**Interfaces:** `descobrir`: busca com *debounce* (≥ 2 caracteres) em `GET /communities?scope=discover&q=`, lista com `CommunityCard` e atalho para entrar; vazio/erro honestos; menor restrito vê o aviso em vez da busca. **Rede:** `Composer` ganha seletor opcional "Publicar em uma comunidade" (só comunidades **públicas** em que o usuário é membro ativo; some quando não há nenhuma); `PostCard` mostra o selo da comunidade (toque abre a comunidade); `busca` ganha o filtro **Comunidades** (reaproveita `useSearch(type="communities")`) com toque para a comunidade; o feed "Seguindo" não muda no app (o servidor inclui as comunidades).

- [ ] **Step 1: Testes:** descobrir busca e mostra resultados, e o toque abre a comunidade; menor vê o aviso; seletor do `Composer` lista só públicas em que é membro e envia `community_id`; sem comunidades, o seletor não aparece; `PostCard` com `community` mostra o selo e navega; selo ausente quando a API não o envia; filtro Comunidades da busca; os testes de `Composer`, `PostCard` e busca da Fase 4 continuam verdes.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: descobrir comunidades e comunidade nos posts da rede"`.

---

### Task 20: Documentação e verificação final

**Files:** Create `docs/decisoes/0009-comunidades-papeis-canais-e-tempo-real.md`; modify `CLAUDE.md`, `docs/decisoes/0002-tempo-real-postgres.md`, `docs/decisoes/0005-menores-de-idade.md`, `docs/decisoes/0008-rede-visibilidade-denuncias-e-moderacao.md`, `docs/decisoes/0003-storage-de-arquivos.md`.

- [ ] **Step 1: Docs.** ADR 0009: todas as Definições; decisões (leitura única SQL = pura com paridade; 404 em vez de 403; WebSocket só com ids e releitura pela API; `pg_notify` na mesma transação; visibilidade da comunidade imutável; menor restrito só em privada por convite e sem imagem; saída das públicas ao virar menor; arquivos de mensagem legíveis por quem lê a mensagem e FK sem `CASCADE`; cópia de anexos compartilhada); **limites conhecidos** (convite de adulto a menor por `username`; sem moderador responsável nem painel; denúncia por 3 contas; contagem diária de mensagens sem trava; releitura por assinante não escala além de centenas por canal; sem não lidas, edição, push; mensagens apagadas por moderador guardam o corpo; sem retenção definida; WebSocket atrás de proxy exige *timeouts* ajustados; polling de 10 s como contingência); o que **não foi verificado**. ADR 0002 vira "implementada", com o contrato final. ADR 0005 move "só comunidades privadas por convite" para "aplicado na Fase 5". ADR 0008: `message` e `community_id`. CLAUDE.md: estado, abas, comandos, regras que o código garante e pendências. Corrigir qualquer frase que o código passou a contradizer.
- [ ] **Step 2: Suítes completas, em sequência.** `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/alembic upgrade head && .venv/bin/alembic check`; depois `cd apps/mobile && npx jest && npx tsc --noEmit`.
- [ ] **Step 3: Migration em dado real.** `downgrade -1` e `upgrade head` no banco de dev com os usuários de teste; contagens de `users`, `posts`, `materials`, `files`, `reports` iguais antes e depois.
- [ ] **Step 4: Teste manual no navegador** (API em 8001 com `CORS_ORIGINS` da porta do Expo; Expo em 8082 sem `CI=1`; **não encerrar 8000/8081**; duas janelas do navegador com contas diferentes; contas: A, B, C adultas com `username`, D menor com `username`): A cria pública `open` "ENEM 2027" e uma privada "Grupo de estudos"; B entra na pública e vê `Geral`; **tempo real:** A e B no mesmo canal em janelas distintas, a mensagem de um aparece na outra sem recarregar; resposta, reação e menção (`@b` destaca para B); A cria canal privado e adiciona só B (C não o vê); A anexa PDF, B o salva numa matéria e aparece na biblioteca com a origem; B compartilha uma questão do catálogo e C toca "Resolver"; A convida D (menor) para o grupo privado, D aceita, envia texto e PDF e **não** consegue imagem, e D **não** encontra a pública em "Descobrir"; A expulsa B e a janela de B perde o canal na hora (`revoked`); 3 contas denunciam uma mensagem e ela some para as demais e aparece "Em análise" para o autor; B publica na Rede escolhendo a comunidade e o selo leva até ela; desligar a rede do navegador mostra "Reconectando…", e ao voltar relê. Anotar o que foi verificado e o que não foi.
- [ ] **Step 5:** `git add docs CLAUDE.md && git commit -m "docs: decisoes da fase 5 e CLAUDE.md atualizado"`.
- [ ] **Step 6:** Relatar o que passou, o que **não** foi verificado (aparelho real, seletor nativo, teclado e rolagem invertida em aparelho, WebSocket atrás de proxy, desempenho com muitas mensagens e muitos assinantes, concorrência entre instâncias do servidor, o limitador em mais de uma instância) e os desvios. Não fazer merge sem pedido.

---

## Pendências fora do código (informar, não resolver)

- **Quem modera as denúncias e as comunidades públicas** antes de abrir a usuários reais, e em quanto tempo responde. Com chat, o risco cresce: a ocultação por 3 denunciantes é o único freio automático.
- **Adulto convidando menor por `username`:** é a regra do ADR 0005 ("privada por convite"), mas sem consentimento dos responsáveis (LGPD art. 14) e sem verificação real de idade a exposição existe. Precisa de decisão jurídica e de produto antes de usuários reais.
- Termos de uso, política de privacidade, **política de retenção de mensagens** e canal de contato para pedidos de remoção.
- Armazenamento S3 e limite de corpo no proxy reverso antes de qualquer deploy com anexos de usuários (ADR 0003); `timeouts` de WebSocket no proxy reverso.
- Notificações push (exigem *development build*) e o que o Android e o iOS permitem em segundo plano.
- Escala: acima de centenas de conectados por canal, trocar `LISTEN/NOTIFY` por Redis ou broker (ADR 0002).
