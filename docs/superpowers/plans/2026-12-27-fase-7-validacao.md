# Fase 7 (Validação) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provar que as Fases 1 a 6 funcionam juntas, fechar os furos de segurança e custo já conhecidos, medir carga e consultas, e deixar escrito o que só dá para validar com chave real e aparelho.

**Architecture:** Nenhuma função nova de produto. Testes transversais no backend (inventário de rotas, fluxos entre módulos), correções pontuais nos módulos existentes, uma migration aditiva (idempotência), scripts de medição contra um banco descartável e um relatório em `docs/validacao/`.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, Postgres, pytest, httpx, `websockets`; Expo SDK 58, Jest; GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (seção 10, Fase 7, e "Verificação"). Limites conhecidos: ADRs 0006, 0008, 0009 e 0010.

## Global Constraints

- pt-BR em textos, comentários e commits (`api: …`, `mobile: …`, `docs: …`), terminando em `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>`.
- Branch `feat/fase-7-validacao` a partir da `master`. Nunca `git add -A` nem `git add .`; não tocar em `Renzotheus_ENEM_120_questoes_com_gabarito.txt`.
- Python 3.12, `.venv/bin/pytest` e `.venv/bin/ruff check .` / `ruff format` (linha ≤ 100). Mobile: `npx jest`, `npx tsc --noEmit`.
- Testes só em `estudos_test` (o `tests/dbguard.py` recusa o resto); nunca dois `pytest` ao mesmo tempo. Migrations só em banco `_migcheck`; scripts de carga só em banco `_load`. Nada roda no `estudos`.
- Nenhum teste chama a rede nem a IA real (`FakeLLM`, `FakeTranscriber`). Nenhum log de conteúdo do usuário.
- O que não se pode ver responde **404**; 403 só por papel, participação ou consentimento; limite de taxa 429 com `Retry-After`.
- Portas 8000 e 8081 podem ser do usuário: usar 8001/8082 e encerrar só o que se iniciou, pelo pid.
- Correção de bug começa por um teste que falha. Se o teste já passar, o limite estava resolvido: registrar no relatório e seguir.

## Review Focus

1. **Trava de conta usada como arma:** alguém erra a senha de outra pessoa de propósito. O bloqueio dura no máximo 15 min e a resposta é igual para e-mail existente e inexistente. (Tarefa 4)
2. **Reenvio depois de falha de rede:** o mesmo `client_id` chega duas vezes, inclusive ao mesmo tempo. Um post, uma troca no Tutor, uma cobrança. (Tarefa 5)
3. **Varredura de órfãos apagando arquivo em uso:** o arquivo ganha um anexo enquanto a limpeza roda, ou acabou de ser enviado. Nada em uso ou com menos de 24 h some. (Tarefa 6)
4. **Upload sem token:** 40 MiB sem autenticação. 401 sem ler o corpo. (Tarefa 3)
5. **Troca de conta no mesmo aparelho:** B entra depois de A. Nenhum rascunho, anexo ou cache de A aparece. (Tarefa 8)

## Fora desta fase

S3, deploy, painel de moderação, consentimento parental e verificação de idade, termos de uso, push, preço e cotas definitivas, modo foco nativo, autorização das bancas. Continuam como bloqueios para abrir a usuários reais.

## Decisões minhas a confirmar

1. **As métricas de sucesso do produto não são medidas nesta fase** (volta em 7 dias; acerto sem dica em questão inédita sobre tema errado). "Validação" aqui é técnica. Hoje não há evento de retorno e `hint_used` é sempre `false`; medir pede uma fase própria, antes de um teste com alunos.
2. Metas de carga (provisórias, para um único servidor): 200 conexões num canal com entrega p95 < 2 s; `GET /feed` p95 < 500 ms com 5.000 posts e 50 leitores simultâneos.
3. Limite por conta no login: 20 falhas em 15 min por e-mail.
4. CI no GitHub Actions (o plano geral não pede).
5. Orçamentos de tokens da geração (Tarefa 7) só se confirmam com chave real.

---

### Task 1: Linha de base e CI

**Files:** Create: `.github/workflows/ci.yml`, `docs/validacao/2026-12-fase-7.md`

**Produces:** o relatório, que as tarefas seguintes preenchem, com as seções `Linha de base`, `Limites conferidos`, `Carga`, `Consultas`, `Acessibilidade`, `Segurança`, `Pendências`.

- [ ] Rodar `pytest`, `ruff check .`, `ruff format --check .`, `npx jest`, `npx tsc --noEmit` e anotar contagens e tempos na `Linha de base`. Falha aqui é corrigida antes de qualquer outra tarefa.
- [ ] Em banco `estudos_migcheck`: `alembic upgrade head`, `downgrade base`, `upgrade head`, `alembic check` → "No new upgrade operations detected". Anotar.
- [ ] Escrever o workflow com dois jobs (`api`, `mobile`), em `push` e `pull_request`. O `api` usa o serviço `pgvector/pgvector:pg17` (a imagem de `infra/docker-compose.yml`), banco `estudos_test` e `TEST_DATABASE_URL` apontando para ele, e repete os comandos acima, inclusive `alembic check`.
- [ ] Commit `docs: linha de base da fase 7 e CI`. O workflow só se comprova depois de um push, que o usuário autoriza.

### Task 2: Inventário de rotas e fluxos entre módulos

**Files:** Create: `apps/api/tests/route_inventory.py`, `apps/api/tests/test_route_inventory.py`, `apps/api/tests/test_flows.py`

**Interfaces:**
- Consumes: matrizes `tests/{post,comment,community,channel,message,ai}_routes.py`; fixtures `client`, `ana`, `bia`, `catalog`, `auth`.
- Produces: `CLASSIFIED: dict[tuple[str, str], Literal["public", "self", "owner", "audience"]]` (chave `(método, caminho do OpenAPI)`). `audience` = coberta por uma das matrizes.

- [ ] Teste `test_every_route_is_classified`: o conjunto de `(método, caminho)` de `create_app().openapi()` é igual às chaves de `CLASSIFIED`.
- [ ] Teste `test_non_public_routes_require_token`: toda rota não `public` responde 401 sem `Authorization`. `public` é só `/health`, `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` e `/files/{file_id}/content` (token na URL: sem token, inválido ou vencido, nunca 200).
- [ ] Teste `test_owner_routes_hide_other_users`: para cada rota `owner` (materiais, flashcards, provas, erros, arquivos, matéria própria e assuntos, questão própria), Bia sobre o recurso de Ana recebe 404 com o mesmo corpo de um id inexistente, e o recurso continua intacto. Controle positivo: Ana recebe 2xx.
- [ ] `test_flows.py`, um teste por fluxo, com as asserções:
  - post com anexo salvo na matéria: o material de Bia continua legível depois de Ana apagar o post;
  - mensagem de canal salva na matéria: idem depois de apagar a mensagem;
  - resposta do Tutor salva e publicada: material e post com `ai_generated`, e o selo permanece ao copiar o post para a biblioteca;
  - sessão de estudo de 5 min: aparece em `/learn/overview`, no `/learn/subjects/{id}/overview` e conta o dia em `/activity/streak`; repetir o mesmo `client_id` não soma;
  - erro em questão: entra em `/mistakes` e em `/today`, e não aparece para Bia;
  - menor restrito: não publica, não comenta, não segue, não entra em comunidade pública e o Tutor não leva histórico.
- [ ] Rodar os três arquivos; corrigir o que falhar, com o bug descrito no relatório.
- [ ] Commit `api: inventário de rotas e fluxos entre módulos`.

### Task 3: Furos de segurança e custo conhecidos

**Files:**
- Modify: `apps/api/src/estudos/core/bodylimit.py`, `modules/ai/retention.py`, `modules/materials/router.py`
- Test: `tests/test_bodylimit.py`, `tests/test_ai_retention.py`, `tests/test_materials.py`

- [ ] `test_multipart_without_token_is_401_before_reading_body`: POST multipart em `/files` e `/recordings/{uuid}/audio` sem token ou com token inválido → 401, e o `receive` nunca é chamado.
- [ ] `BodyLimitMiddleware`: em requisição `multipart/*`, validar o Bearer com `core/security.py::decode_access_token` (sem banco) antes de repassar o `receive`. A rota continua autenticando como hoje.
- [ ] `test_delete_data_keeps_recent_chat_reservation`: reserva `chat` com menos de 15 min continua `reserved` e contando depois de `DELETE /ai/data`.
- [ ] `retention._detach_usage`: não fechar reserva `chat` mais nova que `quota.RESERVATION_TTL`. Ajustar os testes que afirmam a devolução antiga.
- [ ] `test_delete_material_keeps_file_used_elsewhere`: material e foto de perfil apontando o mesmo arquivo (inserido direto no banco, como nos dados antigos) → apagar o material mantém o arquivo e a foto.
- [ ] `delete_material`: travar o arquivo (`FOR UPDATE`) e só apagar se `files.service.in_use()` for falso depois de remover o material.
- [ ] Commit `api: upload sem token recusado antes do corpo, cota do chat e arquivo em uso`.

### Task 4: Limite por conta

**Files:** Modify: `core/ratelimit.py`, `modules/auth/router.py`, `modules/social/router.py`, `modules/profiles/router.py`; Test: `tests/test_ratelimit.py`

**Produces:** `SlidingWindowLimiter.wait_for(key: str) -> float` (consulta sem registrar); `user_rate_limit(name: str, limit: int, window_seconds: float)` (dependência chaveada por `CurrentUser.id`, também zerada por `reset_all`).

- [ ] Testes: `test_login_blocks_account_after_20_failures_from_many_ips`; `test_login_success_does_not_count`; `test_unknown_email_gets_same_response_and_block`; `test_block_expires_after_15_minutes` (relógio injetado).
- [ ] Testes: `test_feed_limited_per_user` e `test_profile_lookup_limited_per_user` (60/min cada; outro usuário no mesmo IP não é afetado).
- [ ] Implementar. A chave do login é o e-mail em minúsculas; só falhas registram.
- [ ] Commit `api: limite por conta no login, no feed e na consulta de perfil`.

### Task 5: Idempotência em posts e no Tutor

**Files:**
- Create: `apps/api/alembic/versions/<rev>_idempotencia.py` (`down_revision = "f2b7a49d1c68"`)
- Modify: models e schemas de `modules/social` e `modules/ai`, `modules/ai/quota.py`, `modules/ai/tutor.py`, `apps/mobile/src/api/{social,ai}.ts`
- Test: `tests/test_posts_create.py`, `tests/test_tutor.py`, Jest `rede-novo.test.tsx`, `ia-tutor.test.tsx`

**Interfaces:** `PostIn.client_id: UUID | None`; `MessageIn.client_id: UUID | None`. Colunas nuláveis `posts.client_id`, `ai_messages.client_id`, `ai_usage.client_id`, com únicos parciais nomeados: `(author_id, client_id)`, `(conversation_id, client_id)` e `(user_id, client_id)` onde `status <> 'released'`. `quota.reserve` ganha `client_id: UUID | None = None`.

- [ ] `test_repeated_client_id_returns_same_post`: duas chamadas (e duas simultâneas) → um post, mesmo id na resposta, um só na contagem diária.
- [ ] `test_repeated_message_returns_stored_exchange`: o segundo envio devolve as mensagens gravadas, `len(fake_llm.requests) == 1`, uma linha `ai_usage`. A busca pela mensagem gravada vem antes de qualquer reserva.
- [ ] `test_concurrent_message_is_409_in_progress`: enquanto o primeiro está no provedor, o segundo recebe 409 `{"code": "in_progress"}` sem chamar o provedor.
- [ ] `test_retry_after_provider_failure_works`: reserva liberada não bloqueia o mesmo `client_id`.
- [ ] Migration e implementação; `upgrade`/`downgrade`/`alembic check` em `_migcheck`.
- [ ] App: gerar `client_id` por rascunho e reutilizá-lo no "Tentar de novo"; tratar `in_progress` relendo a conversa. A janela heurística de 130 s do Tutor sai.
- [ ] Commit `api e mobile: idempotência em posts e no Tutor`.

### Task 6: Varredura de arquivos órfãos

**Files:** Modify: `modules/files/service.py`, `estudos/worker.py`; Test: `tests/test_files_delete.py`

**Produces:** `sweep_unused_files(session_factory, storage: Storage, now: datetime) -> int` (arquivos apagados).

- [ ] Testes: `test_sweep_removes_old_unused_file_and_bytes`; `test_sweep_keeps_recent_file` (menos de 24 h); `test_sweep_keeps_every_kind_of_use` (material, avatar, post, comunidade, mensagem, Tutor, áudio); `test_sweep_skips_locked_file`.
- [ ] Implementar com `in_use()` e `FOR UPDATE SKIP LOCKED`, em lotes de 100; bytes depois do commit. Chamar em `worker._maintain`.
- [ ] Commit `api: varredura de arquivos órfãos`.

### Task 7: Orçamento de tokens da geração

**Files:** Modify: `modules/ai/generation.py`, `modules/ai/prompts.py`; Test: `tests/test_generation.py`

- [ ] `test_budgets_and_limits_match`: `_MAX_TOKENS` = `summary`, `guide` e `exam_review` 6000, `mindmap` 5000; por item, `flashcards` 150, `exercises` e `simulado` 450; o prompt dos três documentos diz no máximo 12 seções de 900 caracteres, e o esquema recusa acima disso.
- [ ] Aplicar os valores nos três lugares (orçamento, prompt, esquema) e conferir que a estimativa da cota usa o novo teto.
- [ ] Commit `api: alinhar orçamento, prompt e esquema da geração`.

### Task 8: Pendências do app

**Files:** Modify: `apps/mobile/src/api/{session.tsx,client.ts}`, `src/features/ia/tutorDrafts.ts`, `src/app/_layout.tsx`, o gravador (`useLessonRecorder`); Test: `session` e `ia-gravar.test.tsx`

**Produces:** `clearTutorDrafts(): void`; `refreshSession(): Promise<boolean>` exportada de `client.ts`, reusando a renovação única já existente.

- [ ] `test_sign_out_clears_user_state`: depois de `signOut`, rascunhos, anexos guardados, `generationRequests` e o cache do TanStack Query estão vazios.
- [ ] `test_audio_upload_renews_token_first`: `refreshSession` é chamada antes do envio do áudio.
- [ ] `test_focus_manager_follows_app_state`: `AppState` em `background` marca `focusManager` sem foco, e o polling para.
- [ ] Implementar e rodar `npx jest && npx tsc --noEmit`.
- [ ] Commit `mobile: limpar estado ao sair, renovar token antes do áudio e pausar em segundo plano`.

### Task 9: Carga de WebSocket e feed

**Files:** Create: `apps/api/scripts/load_seed.py`, `scripts/load_test.py`

**Produces:** banco `estudos_load` com 500 usuários, 5.000 posts, 5 comunidades e 20.000 mensagens.

- [ ] Os dois scripts recusam banco cujo nome não termine em `_load` (teste em `tests/test_dbguard.py`).
- [ ] `load_test.py ws --clients 200` e `load_test.py feed --concurrency 50 --seconds 60`, contra um uvicorn próprio na 8001 com `RATE_LIMIT_ENABLED=false`. Imprimem p50, p95, erros e códigos de fechamento.
- [ ] Rodar e anotar em `Carga`, com a máquina usada. Meta não atingida: corrigir se for consulta ou pool; senão registrar o teto medido.
- [ ] Commit `api: scripts de carga e medições`.

### Task 10: Índices com EXPLAIN

**Files:** Create: `apps/api/scripts/explain_queries.py`; se preciso, migration de índices

- [ ] Sobre `estudos_load`, rodar `EXPLAIN (ANALYZE, BUFFERS)` das consultas reais de: feed (as duas abas), busca (cada tipo), mensagens de canal, comentários, calendário e sequência, overview de matéria, `claim` do worker.
- [ ] Critério: sem `Seq Scan` em tabela com mais de 10.000 linhas e nenhuma consulta acima de 100 ms. Para cada falha, um índice nomeado em migration reversível e o plano antes e depois no relatório. Sem falha, sem migration.
- [ ] Commit `api: índices revisados com EXPLAIN`.

### Task 11: Acessibilidade e responsividade

**Files:** Create: `apps/mobile/__tests__/helpers/a11y.ts`, `__tests__/a11y.test.tsx`; Modify: os componentes que falharem

**Produces:** `unlabeledControls(screen): string[]`: controles pressionáveis sem `accessibilityRole` ou sem nome acessível.

- [ ] Teste que monta o índice das cinco abas, `sessao`, `rede/post/[id]`, o canal e o Tutor e espera `unlabeledControls` vazio.
- [ ] Na web (8082, navegador), percorrer as mesmas telas em 375, 768 e 1280 px, claro e escuro: sem rolagem horizontal, sem texto cortado, alvos de toque ≥ 44 px, foco de teclado visível. Capturas fora do git.
- [ ] Corrigir, anotar em `Acessibilidade` e registrar que leitor de tela em aparelho não foi testado.
- [ ] Commit `mobile: acessibilidade e responsividade`.

### Task 12: Revisão de segurança e fechamento

**Files:** Create: `docs/decisoes/0011-validacao.md`; Modify: `CLAUDE.md`, ADRs 0006, 0008 e 0010 (riscar os limites resolvidos)

- [ ] Rodar `/security-review` sobre o diff da branch e `pip-audit` / `npm audit --omit=dev`. Achado alto ou crítico vira teste e correção; o resto vai para `Segurança` com a decisão.
- [ ] Preencher `Limites conferidos` (resolvido, aceito ou adiado, com motivo) e `Pendências`.
- [ ] Repetir a linha de base inteira e comparar as contagens.
- [ ] Commit `docs: ADR 0011 e CLAUDE.md da fase 7`.

---

## Bloco manual (depende do usuário, não trava o merge)

| O que | Precisa de | Como se comprova |
| --- | --- | --- |
| Tutor, geração e resumo reais | `ANTHROPIC_API_KEY` no `.env` e limite de gasto na conta | Um de cada tipo, `ai_usage` conferida, custo anotado |
| Transcrição real | `uv sync --extra transcription` (baixa o modelo) | Tempo de um áudio de 5 min nesta máquina |
| Uploads, câmera, microfone, lembrete, vibração, tela ligada | *development build* e um Android ou iPhone | Roteiro na seção `Pendências` do relatório |

Sem estes itens, o ADR 0011 diz que a IA e o app nativo **continuam não verificados**.
