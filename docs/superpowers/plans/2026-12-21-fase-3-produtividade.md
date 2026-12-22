# Fase 3 — Produtividade: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transformar a aba Você em painel pessoal (perfil, meta diária, sequência de dias, provas, estatísticas consolidadas, configurações e lembretes reais) e criar o modo foco (Pomodoro, livre e duração personalizada) cuja sessão atualiza matéria, estatísticas e sequência. Toda a atividade vem de dados reais; sem dado, estado vazio.

**Architecture:** Backend em três módulos novos e aditivos: `settings` (preferências do usuário), `exams` (provas, fonte única do "dias para a prova") e `activity` (`activity_days`: um registro por usuário e dia local, gravado na escrita; regras de sequência em função pura). `study_sessions` ganha método, meta, duração planejada e interrupções. As estatísticas consolidadas reaproveitam o cálculo de período do dashboard da Fase 2 (`learn`). Mobile: telas novas dentro da pilha `voce/` e `aprender/foco`, hooks em `src/api/productivity.ts`, lógica do foco em funções puras (`lib/focus.ts`), lembretes locais com `expo-notifications` e persistência da sessão com `AsyncStorage`.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, pytest (apps/api); Expo SDK 58, Expo Router, TanStack Query, Jest + Testing Library (apps/mobile); novas dependências (Task 14, 17 e 18): `expo-notifications`, `expo-keep-awake`, `@react-native-async-storage/async-storage`.

**Spec:** `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (seções 5, 6, 8 e 10 "Fase 3"). Fases 1 e 2 já estão na `master`.

## Global Constraints

- Idioma de textos, commits e comentários: pt-BR. Commits no padrão do repositório (`api: …`, `mobile: …`, `docs: …`) e terminados com `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Migrations só aditivas e reversíveis, com **constraints nomeadas**; rodar `alembic upgrade head`, `downgrade -1`, `upgrade head` e `alembic check` ("No new upgrade operations detected"). Fazer `pg_dump` do banco de dev antes da migration. Nada é apagado: a coluna `enrollments.exam_date` continua existindo (só deixa de ser lida).
- Backend em `apps/api`: Python 3.12, `.venv/bin/pytest` (neste ambiente `uv run` falha dentro de scripts), `.venv/bin/ruff check .` e `ruff format`; linha ≤ 100. Scripts: `.venv/bin/python`.
- Mobile em `apps/mobile`: `npx jest`, `npx tsc --noEmit`; alias `@/` = `src/`; testes em `__tests__/`. Na primeira rodada com cache frio algumas suítes podem falhar por tempo; rodar de novo antes de investigar.
- Nenhum botão decorativo e nenhum dado simulado como real. Um controle só aparece quando a função existe; o que não funciona numa plataforma mostra a explicação no lugar do controle (ex.: lembretes na web).
- Isolamento: toda consulta de dado do usuário filtra por `user_id`; recurso de outro usuário responde **404**. Prova só em matéria visível (`subjects.service.get_visible_subject`).
- "Dia" é sempre o dia **local** no `users.timezone` (padrão `America/Sao_Paulo`). `activity_days.local_date` é gravado no momento da escrita e nunca recalculado (mudar de fuso não reescreve o passado).
- Contraste de texto ≥ 4,5:1 e de elementos gráficos ≥ 3:1 nos dois temas; estado nunca só por cor. Texto sobre cartão pastel usa `onPastel`/`onPastelMuted`.
- Não tocar em `Renzotheus_ENEM_120_questoes_com_gabarito.txt` (arquivo do usuário, não rastreado). Banco de dev: `.devdb` porta 5434 (subir antes dos testes: `/usr/lib/postgresql/18/bin/pg_ctl -D .devdb/data -o "-p 5434 -k /tmp -c listen_addresses=127.0.0.1" -l .devdb/pg.log start`). As portas 8000 e 8081 podem ser do usuário: **não encerrar**; subir as próprias em 8001/8082.

## Definições (valem para API, telas e ADR 0007)

- **Atividade do dia** (`activity_days`): `studied_seconds` = soma das sessões de estudo cujo **início** cai no dia local; `questions_answered` = número de tentativas feitas no dia local. A sessão que atravessa a meia-noite conta inteira no dia em que começou (mesma regra do gráfico de horas da Fase 2).
- **Dia ativo** = `studied_seconds >= 300` (5 min) **ou** `questions_answered >= 5`. Abrir o app não conta. Constantes `QUALIFY_SECONDS = 300` e `QUALIFY_QUESTIONS = 5`.
- **Sequência atual** = dias ativos consecutivos terminando **hoje**; se hoje ainda não é ativo mas ontem foi, a sequência continua viva (conta até ontem). **Maior sequência** = maior bloco de dias ativos consecutivos de todo o histórico.
- **Meta diária** = `user_settings.daily_goal_minutes` (padrão 20, 5 a 600). É um número global do usuário, independente dos `daily_minutes` por matéria (que só dividem o plano do Hoje). **Meta cumprida** no dia = `studied_seconds >= daily_goal_minutes × 60`.
- **Cumprimento de metas no período** = dias com meta cumprida ÷ dias do período (`week` 7, `month` 30; em `all`, dias desde a primeira atividade até hoje; `null` se não há atividade).
- **Matérias com maior dificuldade** = matérias com ao menos 5 tentativas, ordenadas por acerto crescente (calculado no app a partir da lista por matéria).
- **Dias para a prova** = diferença entre a **próxima** prova da matéria (data ≥ hoje local) e hoje local; sem prova futura → `null`.
- **Foco:** Pomodoro = ciclos de 25 min de foco + 5 min de pausa; só o foco conta como estudo. Personalizado = 5 a 240 min, termina sozinho. Livre = sem meta de tempo. Interrupção = o app sair da frente (`AppState` ≠ `active`) enquanto o relógio de foco corre.
- **Sequência é opt-in na tela** (`user_settings.streak_enabled`, padrão `false`): a atividade é sempre registrada (privada), mas cartão e calendário só aparecem quando o usuário liga a opção.

## Desvios do plano geral aprovado (declarados)

- **Módulo nativo Android (Não perturbe + fixar tela) fica fora da fase.** Exige *development build*, não é verificável neste ambiente e o plano geral o marca como opcional. O que o modo foco faz de verdade: cronômetro, tela ligada (`expo-keep-awake`), notificações **do próprio app** suprimidas durante a sessão, contagem de interrupções e vibração nas trocas de fase. A tela diz explicitamente que **não bloqueia outros aplicativos**. `docs/modo-foco-nativo.md` documenta Android, iOS (Family Controls, entitlement da Apple) e web.
- Perfil sem foto, seguidores, pessoas seguidas e comunidades: nada os alimenta antes das Fases 4 e 5 (`avatar_file_id` também fica para a Fase 4). O seletor de visibilidade do perfil também só aparece na Fase 4.
- `user_settings` guarda só o que tem efeito nesta fase (meta, sequência, lembrete). A retenção de gravações entra na Fase 6.
- Lembrete é diário e no mesmo horário (sem dias da semana). Sem som personalizado.
- Sem previsão de desempenho (não pedida para a Fase 3).
- `enrollments.exam_date` deixa de ser lida e escrita (PUT /enrollments ignora o campo); o dado foi copiado para `exams` na migration.

## Review Focus

1. **Vazamento entre usuários:** B lendo/alterando provas, configurações, atividade ou sequência de A; prova em matéria que B não vê. Esperado: 404 (provas) e dados só do próprio usuário (demais). Testes nas Tasks 2, 3, 7 e 9.
2. **Fuso e virada de dia:** sessão às 22h30 locais (01h30 UTC do dia seguinte) conta no dia local; tentativa às 23h50 locais idem; sessão que atravessa a meia-noite conta no dia do início; mudar o fuso não altera `local_date` já gravado. Testes nas Tasks 4 e 6.
3. **Sequência nos limites:** 0 dias; só hoje; hoje ainda inativo e ontem ativo (continua viva); falha de 1 dia (zera); maior ≠ atual; 4 min e 4 questões **não** qualificam; 5 min **ou** 5 questões qualificam. Teste na Task 5.
4. **Dupla contagem:** reenviar a mesma sessão (`client_id`) não soma de novo em `activity_days`; duas tentativas somam 2; gravações simultâneas não perdem soma (upsert atômico). Teste na Task 6.
5. **Provas:** data fora do intervalo permitido recusada; prova de matéria alheia 404; limite de 50 provas; sem prova futura o Hoje não mostra "dias para a prova" nem erro; apagar a prova remove a contagem. Testes nas Tasks 3 e 4.
6. **Tempo do foco:** pausas do Pomodoro nunca entram em `studied_seconds`; modo personalizado congela ao concluir; encerrar antes pede confirmação; sessão < 60 s não é enviada; > 12 h não é enviada (já coberto na Fase 2); método/meta/interrupções inválidos → 422. Testes nas Tasks 8, 15 e 17.
7. **Lembretes e fila local:** sem permissão de notificação a chave **não** liga; na web não há interruptor, só explicação; desligar cancela o agendamento; no foco a notificação do app é suprimida; a fila de sessões pendentes é limpa no logout e uma recusa 4xx definitiva descarta o item (não repete para sempre). Testes nas Tasks 14, 17 e 18.
8. **Usuário novo/vazio:** nenhuma divisão por zero nem `0%` falso; sequência 0; meta 0 de 20 min; estatísticas e calendário com estado vazio. Testes nas Tasks 7, 9, 12 e 13.

---

## Mapa de arquivos

**Backend (criar):** `modules/settings/{__init__,models,schemas,router,service}.py`, `modules/exams/{__init__,models,schemas,router}.py`, `modules/activity/{__init__,models,streaks,service,schemas,router}.py`, `modules/users/clock.py`, 1 migration, testes `test_schema_fase3.py`, `test_settings.py`, `test_exams.py`, `test_today_exams.py`, `test_streaks.py`, `test_activity_recording.py`, `test_activity_api.py`, `test_study_session_focus.py`, `test_learn_global_overview.py`.
**Backend (modificar):** `models.py`, `main.py`, `modules/study/{models,schemas,router}.py`, `modules/attempts/service.py`, `modules/subjects/{schemas,router}.py`, `modules/today/{schemas,service}.py`, `modules/learn/{schemas,service,router}.py`.
**Mobile (criar):** `src/api/productivity.ts`, `src/ui/{Avatar,CalendarGrid}.tsx`, `src/lib/{focus,reminders,activeSession,pendingSessions}.ts`, `src/features/voce/{ProfileHeader,GoalCard,StreakCard,GlobalOverviewSection}.tsx`, `src/features/aprender/ResumeBanner.tsx`, `src/app/(tabs)/voce/{editar-perfil,provas,sequencia,estatisticas,configuracoes}.tsx`, `src/app/(tabs)/aprender/foco.tsx`.
**Mobile (modificar):** `src/app/(tabs)/voce/index.tsx`, `src/app/(tabs)/aprender/index.tsx` e `[subjectId]/{index,estudar}.tsx`, `src/app/(tabs)/_layout.tsx`, `src/app/onboarding.tsx`, `src/features/hoje/HojeSection.tsx`, `src/api/{hooks,learn,types,session}.ts`, `package.json`, `app.json`, setup do Jest se precisar de mock do `AsyncStorage`.
**Docs:** `docs/decisoes/0007-produtividade-sequencia-metas-e-foco.md`, `docs/modo-foco-nativo.md`, `CLAUDE.md`.

---

## Parte A — Backend

### Task 0: Branch e linha de base

- [ ] **Step 1:** `git checkout -b feat/fase-3-produtividade` (a partir da `master`; commitar este plano nela). Subir o Postgres de dev. Backup: `pg_dump` do banco `estudos` para o scratchpad (nunca para dentro do repositório).
- [ ] **Step 2:** Linha de base: `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check .`; `cd apps/mobile && npx jest && npx tsc --noEmit`. Esperado: API 225, mobile 296 testes passando. Anotar no ledger.

---

### Task 1: Esquema da fase 3

**Files:** Create `modules/settings/models.py`, `modules/exams/models.py`, `modules/activity/models.py` (+ `__init__.py`); modify `modules/study/models.py`, `models.py`; generate the migration (`alembic revision --autogenerate -m "produtividade"`, `down_revision = "a7eb149eccb4"`). Test: `tests/test_schema_fase3.py`.

**Interfaces (produz):**
- `UserSettings(user_id PK→users CASCADE, daily_goal_minutes int server_default 20, streak_enabled bool server_default false, reminders_enabled bool server_default false, reminder_time str(5) server_default '19:00')`; checks `ck_user_settings_goal` (5 a 600) e `ck_user_settings_reminder_time` (`~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`).
- `Exam(id, user_id→users CASCADE idx, subject_id→subjects CASCADE, title str(80), exam_date Date, created_at)`; índice `ix_exams_user_date (user_id, exam_date)`.
- `ActivityDay(user_id→users CASCADE, local_date Date, studied_seconds int default 0, questions_answered int default 0)`, **PK composta** `(user_id, local_date)`; check `ck_activity_days_nonneg`.
- `StudySession` ganha `goal str(140) null`, `planned_seconds int null`, `interruptions int server_default 0`; checks `ck_study_sessions_method` (`method in ('free','pomodoro','custom')`), `ck_study_sessions_planned` (`planned_seconds is null or planned_seconds > 0`), `ck_study_sessions_interruptions` (`>= 0`).
- A migration define as constantes `BACKFILL_EXAMS_SQL` (uma linha `exams` com título `'Prova'` para cada `enrollments.exam_date` não nulo) e `BACKFILL_ACTIVITY_SQL` (agrega `attempts.created_at` e `study_sessions.started_at` por dia local `timezone(users.timezone, ts)::date`, somando segundos e tentativas por `(user_id, local_date)`) e as executa no `upgrade`. O `downgrade` remove colunas/tabelas na ordem inversa.

- [ ] **Step 1: Testes:** `test_schema_creates_tables` (as três tabelas e as colunas novas existem); checks: `daily_goal_minutes` 4 e 601 recusados, `reminder_time` `'7:00'`/`'24:00'` recusados, `method='x'` e `planned_seconds=0` recusados, PK composta recusa duplicata de `(user, dia)`; apagar usuário/matéria apaga `exams`/`activity_days` (CASCADE). `test_backfill_exams`: matrícula com `exam_date` vira uma prova `'Prova'`; sem data não gera. `test_backfill_activity_uses_local_day`: usuário `America/Sao_Paulo` com tentativa às 01:30 UTC (= 22:30 do dia anterior) e sessão de 600 s; resultado: tudo no **dia anterior** local, `questions_answered` e `studied_seconds` corretos, e dois dias distintos geram duas linhas. (O teste carrega o módulo da migration por `importlib` a partir do arquivo `*_produtividade.py` e executa as duas constantes SQL.)
- [ ] **Step 2:** FAIL. **Step 3:** modelos, registrar em `models.py`, gerar a migration, **conferir à mão** (constraints nomeadas, backfill, `downgrade`), adicionar as constantes. **Step 4:** `pytest -q`; `alembic upgrade head`, `downgrade -1`, `upgrade head`, `alembic check` no banco de dev (contagens de linhas de `users`/`attempts`/`questions`/`reviews` iguais antes e depois). **Step 5:** `git commit -m "api: esquema da fase 3 (configuracoes, provas, atividade por dia)"`.

---

### Task 2: Configurações do usuário (`/settings`)

**Files:** Create `modules/settings/{schemas,service,router}.py`; modify `main.py`. Test: `tests/test_settings.py`.

**Interfaces:**
- `SettingsOut(daily_goal_minutes: int, streak_enabled: bool, reminders_enabled: bool, reminder_time: str)`; `SettingsPatch` com os mesmos campos todos opcionais (campo ausente não muda; `null` → 422). Validação: meta 5–600, `reminder_time` no formato `HH:MM` 24 h.
- `service.get_settings(session, user) -> SettingsOut` (sem linha = valores padrão `20 / false / false / "19:00"`, **sem criar linha no GET**); `service.update_settings(session, user, patch) -> SettingsOut` (upsert por `insert … on_conflict_do_update` só com os campos enviados).
- `GET /settings`, `PATCH /settings`.

- [ ] **Step 1: Testes:** `test_defaults_for_new_user_without_creating_row`; `test_patch_partial_keeps_other_fields`; `test_patch_twice_updates_same_row`; 422 para meta 4 e 601, hora `"7:00"`, `"24:00"`, `"19:60"`, campo `null`; `test_isolated_between_users` (o PATCH de ana não muda bia); 401 sem login.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: configuracoes do usuario (meta, sequencia e lembrete)"`.

---

### Task 3: Provas (`/exams`)

**Files:** Create `modules/exams/{schemas,router}.py`; create `modules/users/clock.py`; modify `main.py`. Test: `tests/test_exams.py`.

**Interfaces:**
- `users/clock.py`: `local_today(user: User, now: datetime | None = None) -> date` (data atual no `user.timezone`; `now` com fuso, padrão agora em UTC).
- `ExamIn(subject_id: UUID, title: str, exam_date: date)`; título `strip`, 1–80 caracteres; data entre `2000-01-01` e hoje local + 5 anos. `ExamPatch(title?: str, exam_date?: date)` (mesmas regras). `ExamOut(id, subject_id, subject_name, title, exam_date, days_left: int)` (`days_left` = data − hoje local; negativo = já passou).
- `POST /exams` → 201 (matéria não visível → 404; mais de 50 provas do usuário → 409). `GET /exams?scope=upcoming|past|all` (padrão `upcoming` = data ≥ hoje local, ordem crescente; `past` ordem decrescente). `PATCH /exams/{id}`, `DELETE /exams/{id}` → 204. Prova de outro usuário → 404 em todas.

- [ ] **Step 1: Testes:** criar/listar/editar/apagar; `test_scope_filters_use_local_today` (usuário em `Asia/Tokyo` às 23h UTC: a prova de "hoje" local aparece em `upcoming`, a de "ontem" local em `past`); `test_other_users_subject_is_404`; `test_other_users_exam_is_404` (PATCH, DELETE, e não aparece em GET); `test_limit_50_exams_is_409`; 422 para título vazio/81 caracteres, data antes de 2000 e a mais de 5 anos; `test_days_left_negative_for_past`; `test_clock_local_today_respects_timezone` (unitário).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: provas por materia"`.

---

### Task 4: Hoje e cartões passam a usar as provas

**Files:** Modify `modules/today/{schemas,service}.py`, `modules/learn/service.py` (`subject_cards`), `modules/subjects/{schemas,router}.py`. Test: `tests/test_today_exams.py`; ajustar `tests/test_cycle.py`, `tests/test_learn_cards.py`, `tests/test_real_questions.py` se algum depender de `exam_date` na matrícula.

**Interfaces:**
- `EnrollmentIn` deixa de ter `exam_date` (corpo antigo com o campo continua válido: o campo é ignorado) e `EnrollmentOut` também. `PUT /enrollments/{subject_id}` só grava `daily_minutes`.
- `TodayOut.exam_date` e `days_to_exam` passam a vir da **próxima prova** da matéria (data ≥ hoje local do usuário, via `local_today`); `TodayOut` ganha `exam_title: str | None`. Sem prova futura → os três `null` (some o antigo "prova já passou": provas passadas ficam em Provas).
- `_pick_enrollment` sem `subject_id`: matrícula cuja próxima prova é a mais próxima primeiro; sem prova vai para o fim.
- `SubjectCard.exam_date` = data da próxima prova da matéria (mesmo nome, nova origem).

- [ ] **Step 1: Testes:** `test_days_to_exam_from_next_upcoming_exam` (duas provas futuras: vale a mais próxima); `test_past_exam_is_ignored_and_days_to_exam_is_null`; `test_today_without_exams_has_null_countdown_and_no_error`; `test_deleted_exam_removes_countdown`; `test_exam_today_local_counts_zero_days` (usuário em fuso com virada diferente do UTC); `test_default_subject_is_the_one_with_nearest_exam`; `test_card_exam_date_is_next_exam`; `test_enrollment_put_ignores_exam_date_field`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (subconsulta com `min(exam_date)` por matéria e `outerjoin`). **Step 4:** `pytest -q` (suíte inteira: nada que dependia da matrícula pode quebrar), `ruff`. **Step 5:** `git commit -m "api: contagem para a prova vem da tabela de provas"`.

---

### Task 5: Regras da sequência (função pura)

**Files:** Create `modules/activity/streaks.py`. Test: `tests/test_streaks.py`.

**Interfaces:**
- `QUALIFY_SECONDS = 300`, `QUALIFY_QUESTIONS = 5`.
- `is_active_day(studied_seconds: int, questions_answered: int) -> bool`.
- `compute_streaks(active: set[date], today: date) -> tuple[int, int]` = `(current, longest)`. `current`: dias consecutivos terminando hoje; se hoje não está em `active` mas ontem está, conta a partir de ontem; senão 0. `longest`: maior bloco consecutivo de todo o conjunto (0 se vazio).

- [ ] **Step 1: Testes (parametrizados):** vazio → `(0, 0)`; só hoje → `(1, 1)`; hoje + ontem + anteontem → `(3, 3)`; ontem e anteontem sem hoje → `(2, 2)` (viva); só anteontem → `(0, 1)`; buraco de 1 dia (hoje, ontem, 3 dias atrás) → `(2, 2)`; bloco antigo maior que o atual → `longest > current`; virada de mês e de ano (31/12 → 01/01); `is_active_day`: `(299, 4)` falso, `(300, 0)` verdadeiro, `(0, 5)` verdadeiro, `(0, 0)` falso.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: regras puras da sequencia de dias"`.

---

### Task 6: Registro da atividade

**Files:** Create `modules/activity/service.py`; modify `modules/study/router.py`, `modules/attempts/service.py`. Test: `tests/test_activity_recording.py`.

**Interfaces:**
- `service.record_study(session, user, started_at: datetime, seconds: int) -> None` e `service.record_question(session, user, when: datetime) -> None`: upsert atômico (`insert … on_conflict_do_update` somando na coluna, nunca ler-e-gravar) em `activity_days` no **dia local** de `started_at`/`when` no `user.timezone`.
- `POST /study-sessions` chama `record_study` **somente quando a sessão foi criada** (201); o reenvio (200) não soma. `record_attempt` chama `record_question` na mesma transação da tentativa.

- [ ] **Step 1: Testes:** `test_session_counts_on_local_day` (22h30 locais = 01h30 UTC do dia seguinte → dia local anterior); `test_session_crossing_midnight_counts_on_start_day`; `test_replayed_session_does_not_add_again` (segundo POST com o mesmo `client_id`: mesma linha, segundos iguais); `test_attempt_adds_one_question` e duas tentativas somam 2; `test_attempt_at_23_50_local_counts_on_that_local_day`; `test_two_users_do_not_share_rows`; `test_concurrent_attempts_do_not_lose_counts` (`asyncio.gather` de 5 tentativas → `questions_answered == 5`); `test_changing_timezone_does_not_rewrite_past_days` (grava, muda `users.timezone`, linha antiga mantém `local_date`).
- [ ] **Step 2:** FAIL. **Step 3:** implementar e ligar nos dois pontos. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: registra atividade por dia local ao estudar e responder"`.

---

### Task 7: API de sequência e calendário

**Files:** Create `modules/activity/{schemas,router}.py`; modify `main.py`. Test: `tests/test_activity_api.py`.

**Interfaces:**
- `DayOut(date: date, studied_seconds: int, questions_answered: int, active: bool, goal_met: bool)`.
- `StreakOut(current: int, longest: int, active_days_total: int, today: DayOut, goal_minutes: int, min_seconds: int, min_questions: int)` (`min_*` expõem a regra para a tela explicá-la sem copiar números). `today` é `DayOut` zerado se não há linha. `goal_minutes` vem de `settings` (padrão 20).
- `GET /activity/streak` e `GET /activity/calendar?month=YYYY-MM` → `list[DayOut]` só dos dias com registro no mês (o app preenche os vazios); mês inválido (`2026-13`, `abc`) → 422.

- [ ] **Step 1: Testes:** usuário novo → `current 0`, `longest 0`, `active_days_total 0`, `today` zerado, `goal_minutes 20`, sem erro; sequência calculada a partir das linhas (inserir `activity_days` direto); dia com 4 min e 4 questões não conta em `active_days_total`; `goal_met` respeita a meta configurada (trocar a meta no `PATCH /settings` muda o resultado); calendário só do mês pedido e só do próprio usuário (bia não vê as linhas de ana); `test_streak_uses_local_today` (usuário em fuso à frente do UTC); 422 de mês inválido; 401 sem login.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (carregar só as datas ativas para `compute_streaks`). **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: sequencia de dias e calendario de atividade"`.

---

### Task 8: Sessões de estudo com método, meta e interrupções

**Files:** Modify `modules/study/{schemas,router}.py`. Test: `tests/test_study_session_focus.py`.

**Interfaces:** `StudySessionIn` ganha `method: Literal["free","pomodoro","custom"] = "free"`, `goal: str | None = None` (`strip`, vazio → `None`, até 140), `planned_seconds: int | None = None` (300 a 14 400; **obrigatório** quando `method == "custom"` e **proibido** nos demais), `interruptions: int = Field(0, ge=0, le=1000)`. `StudySessionOut` devolve os mesmos campos. O corpo antigo (só os campos da Fase 2) continua válido e grava `method="free"`.

- [ ] **Step 1: Testes:** corpo antigo → 201 com `method == "free"`; sessão `custom` com `planned_seconds=1500` persiste tudo; `custom` sem `planned_seconds` → 422; `pomodoro` com `planned_seconds` → 422; `goal` de 141 caracteres → 422 e `"  "` vira `None`; `interruptions=-1` e `1001` → 422; `method="zen"` → 422; replay devolve a sessão original com os campos originais (200).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q` (inclui `test_study_sessions.py` da Fase 2), `ruff`. **Step 5:** `git commit -m "api: sessoes de estudo com metodo, meta e interrupcoes"`.

---

### Task 9: Estatísticas consolidadas (`GET /learn/overview`)

**Files:** Modify `modules/learn/{schemas,service,router}.py`. Test: `tests/test_learn_global_overview.py`.

**Interfaces:**
- Refator sem mudar comportamento: extrair de `build_overview` um helper de janela (`_window(user, period, now) -> (tz, today, days, start_date, window_start)`) e o de série de horas, usados também pelo cálculo global. Os testes da Fase 2 (`test_learn_overview.py`) são a rede de segurança.
- `SubjectLine(subject_id, name, studied_seconds, answered, correct, accuracy: float | None)`; `GoalCompliance(goal_minutes: int, days_in_period: int, days_met: int, rate: float | None)`; `GlobalOverview(period, studied_seconds_total, studied_seconds_last_7d, answered, correct, incorrect, accuracy, first_try: FirstTry, series: Series, subjects: list[SubjectLine], goal: GoalCompliance)`.
- `GET /learn/overview?period=week|month|all` (todas as matérias **matriculadas** do usuário; `answered` etc. no período; horas totais e dos 7 dias ignoram o filtro, como na Fase 2). `goal` vem de `activity_days` + `user_settings` conforme as definições acima.

- [ ] **Step 1: Testes:** usuário novo → zeros, `accuracy None`, `series` com 7 pontos zerados, `subjects == []`, `goal.rate None`; duas matérias: totais somam, `subjects` traz uma linha por matéria matriculada com seu acerto; `first_try` conta só a primeira tentativa por questão; período `week` exclui tentativa de 8 dias atrás; `all` usa buckets mensais; `goal`: meta 5 min e dois dias com ≥ 5 min em 7 → `days_met == 2`, `days_in_period == 7`; matéria não matriculada não aparece; isolamento entre usuários; fuso (sessão às 22h30 locais no dia local certo).
- [ ] **Step 2:** FAIL. **Step 3:** refatorar + implementar. **Step 4:** `pytest -q` (Fase 2 intacta), `ruff`, `ruff format --check`. **Step 5:** `git commit -m "api: estatisticas consolidadas de todas as materias"`.

---

### Checkpoint da parte A

- [ ] `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/alembic check`. Esperado: tudo verde (≈ 225 + os testes novos). Anotar no ledger. Só então começar a parte B.

---

## Parte B — Mobile

### Task 10: Você — perfil e estrutura da tela

**Files:** Create `src/api/productivity.ts`, `src/ui/Avatar.tsx`, `src/features/voce/ProfileHeader.tsx`, `src/app/(tabs)/voce/editar-perfil.tsx`; modify `src/api/types.ts`, `src/app/(tabs)/voce/index.tsx`. Test: `__tests__/profile.test.tsx` (+ ajustar `voce.test.tsx`).

**Interfaces:**
- `types.ts`: `Me { id, email, birth_date, username, display_name, bio, timezone, profile_visibility, is_restricted_minor }`.
- `productivity.ts`: `useMe()` (`GET /me`, chave `["me"]`), `useUpdateProfile()` (`PATCH /me`; ao sucesso grava em `["me"]`).
- `Avatar({ name, size })`: círculo com as iniciais (sem foto), `accessibilityLabel="Iniciais de <nome>"`; sem nome usa a inicial do e-mail.
- `ProfileHeader`: avatar, nome de exibição (ou e-mail), `@usuario` se houver, bio se houver, texto "Perfil privado" e botão "Editar perfil" → `/voce/editar-perfil`. **Não** mostra seguidores, seguindo nem comunidades (desvio declarado).
- `editar-perfil.tsx`: campos Nome de exibição, Nome de usuário, Bio (280), Data de nascimento (dd/mm/aaaa, `parseBrDate`); salvar envia só os campos alterados; `null` limpa. 409 → "Esse nome de usuário já está em uso."; 422 → mensagem do campo; botão "Salvar" desabilitado sem mudança.
- `voce/index.tsx`: `ProfileHeader`, `Hoje`, `DesempenhoSection` (sai na Task 13), `Sair`.

- [ ] **Step 1: Testes:** cabeçalho mostra nome, `@usuario` e bio; sem nome mostra o e-mail; "Editar perfil" navega; formulário salva só o que mudou (corpo do PATCH), limpa a bio vazia com `null`, mostra o erro 409 de nome em uso e a data inválida sem chamar a API; tema escuro renderiza.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: perfil na aba Voce e edicao do perfil"`.

---

### Task 11: Provas no app

**Files:** Create `src/app/(tabs)/voce/provas.tsx`; modify `src/api/productivity.ts` (`useExams`, `useCreateExam`, `useUpdateExam`, `useDeleteExam`), `src/api/{hooks,types}.ts`, `src/app/onboarding.tsx`, `src/features/hoje/HojeSection.tsx`. Test: `__tests__/provas.test.tsx` (+ ajustar `hoje.test.tsx`, `auth-screens.test.tsx`, `tabs-layout.test.tsx`, `dashboard.test.tsx`, `adicionar.test.tsx`, `own-content.test.tsx`, `praticar.test.tsx`, `queue.test.ts` nos pontos que montam `exam_date` em matrículas).

**Interfaces:**
- `types.ts`: `Exam { id, subject_id, subject_name, title, exam_date, days_left }`; `Enrollment` perde `exam_date`; `Today` ganha `exam_title: string | null`.
- Hooks: `useExams(scope: "upcoming" | "past" | "all")` (`GET /exams?scope=`), `useCreateExam()` (`POST /exams`), `useUpdateExam()`, `useDeleteExam()`; todos invalidam `["exams"]` e `["today"]`/`["learn"]`.
- Tela Provas: abas "Próximas" e "Anteriores"; formulário (matéria entre as matriculadas, título, data dd/mm/aaaa); remover em dois toques ("Remover" → "Confirmar remoção"); estado vazio "Nenhuma prova cadastrada."
- Onboarding: continua pedindo a data (opcional); se houver, chama `PUT /enrollments` e depois `POST /exams` com título "Prova". Hoje: o cartão mostra `exam_title` junto dos dias; sem prova futura mostra "Adicionar prova" que leva a `/voce/provas` (deixa de levar ao onboarding).

- [ ] **Step 1: Testes:** lista separa próximas e anteriores e mostra "faltam N dias"/"há N dias" em texto; criar prova envia `subject_id`, `title` e `exam_date` em ISO; data inválida não chama a API; remover pede confirmação; estado vazio; onboarding com data cria a prova (duas chamadas, na ordem), sem data só a matrícula; Hoje mostra o título e o link "Adicionar prova" sem prova futura.
- [ ] **Step 2:** FAIL. **Step 3:** implementar e atualizar as fixtures antigas. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: provas na aba Voce e no onboarding"`.

---

### Task 12: Meta diária e sequência de dias

**Files:** Create `src/ui/CalendarGrid.tsx`, `src/features/voce/{GoalCard,StreakCard}.tsx`, `src/app/(tabs)/voce/sequencia.tsx`; modify `src/api/productivity.ts` (`useSettings`, `useStreak`, `useCalendar`), `src/api/{hooks,learn}.ts` (invalidar `["activity"]` ao responder questão e ao salvar sessão), `src/app/(tabs)/voce/index.tsx`. Test: `__tests__/streak.test.tsx`, `__tests__/calendar-grid.test.tsx`.

**Interfaces:**
- `useSettings()` (`GET /settings`, chave `["settings"]`); `useStreak()` (`GET /activity/streak`, chave `["activity","streak"]`); `useCalendar(month: string)` (`GET /activity/calendar?month=`, chave `["activity","calendar",month]`).
- `CalendarGrid({ year, month, days: DayOut[], onPrev, onNext })`: grade de semanas começando no domingo, nome do mês em pt-BR; cada célula tem o número do dia e, quando `active`, um marcador preenchido **mais** `accessibilityLabel="<dia> de <mês>: <N> min estudados, <M> questões, dia ativo"` (estado nunca só por cor); dia de hoje com contorno; botões "Mês anterior"/"Próximo mês" (próximo desabilitado no mês atual).
- `GoalCard`: sempre visível. "Meta de hoje", barra "X de Y min" (X = minutos de `today.studied_seconds`, Y = `goal_minutes`) e o texto "Meta cumprida" quando `goal_met`. Botão "Configurar meta" → `/voce/configuracoes`.
- `StreakCard`: só renderiza se `settings.streak_enabled`; mostra "Sequência atual N dias", "Maior sequência N dias", "Dias ativos N" e "Ver calendário" → `/voce/sequencia`; texto da regra montado com `min_seconds`/`min_questions` ("1 dia conta com 5 minutos de estudo ou 5 questões respondidas").
- `sequencia.tsx`: calendário do mês (navegável) + os mesmos números; se a sequência está desligada mostra o `EmptyState` "Ative a sequência em Configurações" com o botão para lá.

- [ ] **Step 1: Testes:** `CalendarGrid` — fevereiro de 2026 começa no domingo certo e tem 28 células de dia; dia ativo tem rótulo textual; "Próximo mês" desabilitado no mês atual. `GoalCard` — 12 de 20 min, "Meta cumprida" só quando `goal_met`, usuário novo mostra "0 de 20 min" (nada de erro). `StreakCard` — não aparece com `streak_enabled=false` (e a API de streak nem é chamada), aparece com os três números quando ligado; tela `sequencia` desligada mostra o convite para ativar; navegar para o mês anterior pede `?month=` do mês anterior.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: meta diaria e sequencia de dias com calendario"`.

---

### Task 13: Estatísticas consolidadas no app

**Files:** Create `src/features/voce/GlobalOverviewSection.tsx`, `src/app/(tabs)/voce/estatisticas.tsx`; modify `src/api/productivity.ts` (`useGlobalOverview(period)`, chave `["learn","overview","global",period]`), `src/api/types.ts`, `src/features/voce/DesempenhoSection.tsx` (mantida, agora usada só aqui), `src/app/(tabs)/voce/index.tsx` (a seção Desempenho sai; entra a linha "Estatísticas" → `/voce/estatisticas`). Test: `__tests__/estatisticas.test.tsx` (+ ajustar `voce.test.tsx`).

**Interfaces:** `GlobalOverviewSection({ period })` reutiliza `SegmentedControl`/chips de período, `BarChart` (horas por dia/mês), `DonutChart` (certas × erradas) e `BarList` (acerto por matéria). Indicadores: horas totais, últimos 7 dias, questões resolvidas, taxa geral de acerto, acerto na 1ª tentativa, **"Matérias com maior dificuldade"** (até 3, menor acerto, mínimo 5 tentativas; sem nenhuma elegível mostra "Resolva mais questões para ver isso."), **"Cumprimento das metas"** (`days_met` de `days_in_period` dias; `null` → "Ainda sem dados"). Abaixo, `DesempenhoSection` (por assunto e minutos por dia).

- [ ] **Step 1: Testes:** usuário vazio mostra estados vazios sem `0%`; com dados mostra os números da API e a lista de dificuldade ordenada por acerto (com 4 tentativas a matéria **não** entra); trocar o período chama a API com o novo `period`; "Cumprimento das metas" mostra "2 de 7 dias"; erro de rede mostra `ErrorState` com tentar de novo; tema escuro.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: estatisticas consolidadas na aba Voce"`.

---

### Task 14: Configurações e lembretes

**Files:** Create `src/app/(tabs)/voce/configuracoes.tsx`, `src/lib/reminders.ts`; modify `src/api/productivity.ts` (`useUpdateSettings`), `src/app/(tabs)/_layout.tsx` (sincronização), `src/app/(tabs)/voce/index.tsx` (link), `package.json`/`app.json` (via `npx expo install expo-notifications`; plugin `expo-notifications` no `app.json`). Test: `__tests__/configuracoes.test.tsx`, `__tests__/reminders.test.ts` (mock de `expo-notifications`).

**Interfaces:**
- `reminders.ts`: `remindersSupported: boolean` (`Platform.OS !== "web"`); `ensureReminderPermission(): Promise<boolean>` (pede se ainda não concedida); `syncReminder(enabled: boolean, time: string, goalMinutes: number): Promise<void>` (cancela os agendamentos do app e, se `enabled`, agenda **uma** notificação diária recorrente em `HH:MM` com título "Hora de estudar" e corpo "Sua meta de hoje: N minutos."; cria o canal Android `lembretes`); `setFocusActive(active: boolean)` e o `setNotificationHandler` que **não exibe** notificação enquanto `focusActive` é verdadeiro (usado na Task 17).
- `useReminderSync()` (no layout das abas): quando `settings` carrega e `remindersSupported`, chama `syncReminder` com os valores do servidor (garante que reinstalar/trocar de aparelho reagenda).
- Tela Configurações, seções: **Meta diária** (campo numérico em minutos + "Salvar"; 5–600), **Sequência de dias** (interruptor "Mostrar minha sequência" + texto da regra), **Lembrete diário** (interruptor + campo de horário HH:MM; na web **não há interruptor**: texto "Lembretes funcionam no aplicativo do celular."), **Fuso horário** (mostra o atual e o botão "Usar o fuso deste aparelho" → `PATCH /me {timezone}` com `Intl.DateTimeFormat().resolvedOptions().timeZone`).
- Ligar o lembrete: `ensureReminderPermission()`; se negada, a chave **não** liga e aparece "Permita as notificações nos ajustes do aparelho."; só depois do `PATCH /settings` bem-sucedido chama `syncReminder`. Desligar chama `syncReminder(false, …)`.

- [ ] **Step 1: Testes:** `reminders` — `syncReminder(true,"19:00",20)` cancela os agendamentos antigos e agenda uma notificação diária às 19:00 com o corpo certo; `syncReminder(false, …)` só cancela; horário inválido não agenda; o handler suprime a exibição com `setFocusActive(true)` e exibe com `false`. Tela — meta fora de 5–600 mostra erro e não chama a API; salvar meta envia `PATCH /settings {daily_goal_minutes}`; interruptor de sequência envia `{streak_enabled}`; permissão negada mantém o lembrete desligado e **não** envia `reminders_enabled: true`; permissão concedida liga, salva e agenda; na web (`Platform.OS = "web"`) não há interruptor e aparece a explicação; "Usar o fuso deste aparelho" envia o fuso do `Intl`.
- [ ] **Step 2:** FAIL. **Step 3:** `npx expo install expo-notifications` (só essa dependência no diff de `package.json`), implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: configuracoes, meta diaria e lembrete diario"`.

---

### Task 15: Modo foco — lógica pura

**Files:** Create `src/lib/focus.ts`. Test: `__tests__/focus.test.ts`.

**Interfaces:**
- `type FocusMethod = "free" | "pomodoro" | "custom"`; `type FocusConfig = { method: FocusMethod; plannedSeconds: number | null; goal: string }`.
- Constantes `POMODORO_FOCUS = 1500`, `POMODORO_BREAK = 300`, `CUSTOM_MIN_MINUTES = 5`, `CUSTOM_MAX_MINUTES = 240`.
- `focusProgress(config, elapsedSeconds): { phase: "focus" | "break" | "done"; studiedSeconds: number; remainingSeconds: number | null; cycle: number }`, em que `elapsedSeconds` é o tempo com o relógio **correndo** (a pausa do usuário já está fora, vem do `stopwatch`):
  - `free`: `phase "focus"`, `studiedSeconds = elapsed`, `remainingSeconds null`, `cycle 1`.
  - `custom`: `studiedSeconds = min(elapsed, planned)`, `remainingSeconds = planned − studiedSeconds`, `phase "done"` quando `elapsed >= planned`.
  - `pomodoro`: ciclo de 1 800 s; `studiedSeconds = ciclos_completos × 1500 + min(resto, 1500)`; `phase "focus"` se `resto < 1500`, senão `"break"`; `remainingSeconds` = o que falta na fase; `cycle = ciclos_completos + 1`.
- `validateCustomMinutes(text: string): number | null` (inteiro entre 5 e 240, senão `null`).

- [ ] **Step 1: Testes:** `free` não tem fim; `custom` 25 min: aos 600 s restam 900, aos 1 500 s está `done`, aos 2 000 s continua `done` com `studiedSeconds == 1500`; `pomodoro`: 0 s → foco, 1 499 s → foco, 1 500 s → pausa com 300 s restantes e `studiedSeconds == 1500`, 1 799 s → pausa, 1 800 s → foco do ciclo 2 com `studiedSeconds == 1500`, 2 000 s → `studiedSeconds == 1700`; `studiedSeconds` nunca diminui conforme o tempo passa; `validateCustomMinutes("4")`, `"241"`, `"abc"`, `"25.5"`, `""` → `null`, `"5"` e `"240"` válidos.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: logica pura do modo foco (livre, pomodoro e personalizado)"`.

---

### Task 16: Modo foco — configurar e iniciar

**Files:** Create `src/app/(tabs)/aprender/foco.tsx`; modify `src/app/(tabs)/aprender/index.tsx` (botão destacado "Começar estudo"), `src/app/(tabs)/aprender/[subjectId]/index.tsx` (o botão "Começar estudo" passa a abrir `foco` com a matéria já escolhida), `src/features/hoje/HojeSection.tsx` (botão "Estudar com cronômetro"). Test: `__tests__/foco-setup.test.tsx`.

**Interfaces:** `foco.tsx` recebe `?subjectId=` opcional. Escolher a matéria (chips das **matriculadas**; sem matrícula → `EmptyState` "Adicione uma matéria para estudar" com botão para `aprender/adicionar`), método (Livre · Pomodoro 25/5 · Personalizado), duração em minutos (campo só no personalizado, validado por `validateCustomMinutes`) e meta da sessão (texto opcional, até 140). "Iniciar" navega para `/aprender/<id>/estudar` com `params { method, minutes, goal }`. Mostra, em texto fixo, **"Este modo não bloqueia outros aplicativos neste aparelho."** e o que ele faz (mantém a tela ligada e silencia os avisos do próprio app).

- [ ] **Step 1: Testes:** sem matrícula mostra o convite e não há "Iniciar"; matéria vinda por parâmetro já selecionada; "Iniciar" livre navega com `method: "free"`; Pomodoro navega com `method: "pomodoro"` e sem `minutes`; Personalizado com "4" mostra erro e não navega, com "50" navega com `minutes: "50"`; a meta é enviada cortada e vazia vira ausente; o aviso de que não bloqueia outros apps está na tela; o cartão da Aprender e o botão do dashboard abrem `foco`; Hoje tem o botão "Estudar com cronômetro" com a matéria atual.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: tela para configurar e iniciar o modo foco"`.

---

### Task 17: Modo foco — cronômetro

**Files:** Modify `src/app/(tabs)/aprender/[subjectId]/estudar.tsx`, `src/api/learn.ts` (`StudySessionBody` ganha `method`, `goal`, `planned_seconds`, `interruptions`); `npx expo install expo-keep-awake`. Test: ampliar `__tests__/estudar.test.tsx` (os 8 testes atuais do modo livre devem continuar passando sem mudança).

**Interfaces:** a tela lê `method`, `minutes` e `goal` dos parâmetros (padrão `free`). Mostra a meta, o relógio (regressivo em `custom`, da fase atual em `pomodoro`, progressivo em `free`), o rótulo textual da fase ("Foco · ciclo 2", "Pausa", "Concluído") e `studiedSeconds` de `focusProgress`. Enquanto o relógio corre: `useKeepAwake`, `setFocusActive(true)` (e `false` ao sair/encerrar) e contagem de interrupções via `AppState` (`active` → outro estado enquanto corre e a fase é de foco). `Vibration.vibrate(200)` na troca foco↔pausa e ao concluir. `custom` ao concluir congela o relógio e oferece "Salvar sessão". Nos métodos `pomodoro` e `custom`, "Encerrar" abre a confirmação **"Encerrar agora? Você estudou N min."** com "Salvar e encerrar" e "Continuar" (em `free` mantém o botão direto "Encerrar e salvar"). Corpo enviado: `studied_seconds = studiedSeconds`, `method`, `goal`, `planned_seconds` (só `custom`), `interruptions`. Mantêm-se: mínimo de 60 s, máximo de 12 h, mesmo `client_id` no reenvio, descartar em recusa definitiva. A frase "Fechar o app durante a sessão perde o tempo registrado" só é removida na Task 18.

- [ ] **Step 1: Testes (fake timers):** `custom` de 5 min: aos 60 s mostra "04:00", aos 300 s mostra "Concluído" e o relógio não anda mais; salvar envia `method "custom"`, `planned_seconds 300`, `studied_seconds 300`; `pomodoro` aos 1 500 s mostra "Pausa", aos 1 700 s o corpo enviado ao encerrar tem `studied_seconds 1500` (pausa fora); encerrar em Pomodoro mostra a confirmação e "Continuar" não chama a API; interrupções: simular `AppState` indo a `background` e voltando duas vezes → `interruptions 2`, e a mudança durante a pausa do Pomodoro **não** conta; `useKeepAwake` ativo só enquanto corre; `setFocusActive` verdadeiro durante a sessão e falso ao encerrar; `Vibration.vibrate` na troca de fase; o texto "não bloqueia outros aplicativos" aparece; meta digitada aparece e vai no corpo.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest` (suítes antigas de `estudar` intactas), `tsc`. **Step 5:** `git commit -m "mobile: cronometro do modo foco com pomodoro, meta e interrupcoes"`.

---

### Task 18: Sessão sobrevive ao fechamento e fila de pendentes

**Files:** Create `src/lib/activeSession.ts`, `src/lib/pendingSessions.ts`, `src/features/aprender/ResumeBanner.tsx`; modify `src/app/(tabs)/aprender/[subjectId]/estudar.tsx`, `src/app/(tabs)/aprender/index.tsx`, `src/app/(tabs)/_layout.tsx`, `src/api/{hooks,session}.ts` (limpar no logout e no login/cadastro); `npx expo install @react-native-async-storage/async-storage` (mock oficial no setup do Jest). Test: `__tests__/active-session.test.ts`, `__tests__/pending-sessions.test.ts`, `__tests__/resume.test.tsx`.

**Interfaces:**
- `activeSession.ts`: `type ActiveSnapshot = { subjectId; config: FocusConfig; watch: Stopwatch; clientId: string; interruptions: number; savedAt: number }`; `saveActive(s)`, `loadActive(): Promise<ActiveSnapshot | null>`, `clearActive()`; `pauseAtSave(s): ActiveSnapshot` (se o relógio estava correndo, fecha o trecho em `savedAt` e deixa **pausado**: o tempo em que o app esteve fechado não conta; o usuário retoma). A tela grava o snapshot a cada mudança de estado e a cada 15 s enquanto corre.
- `pendingSessions.ts`: `enqueue(body: StudySessionBody)`, `loadPending()`, `flushPending(post: (b) => Promise<unknown>): Promise<void>` (envia na ordem; **remove** o item em sucesso ou em 4xx definitivo (exceto 401/408/429); **mantém** em erro de rede/5xx/429; nunca laça para sempre: uma passada por chamada), `clearPending()`.
- Tela de estudo: falha por **rede** ganha o botão "Salvar depois" (enfileira, limpa o snapshot e volta); ao abrir `estudar` com `resume=1` restaura o snapshot (pausado). `ResumeBanner` na Aprender: "Sessão em andamento · <matéria> · N min" com "Retomar" e "Descartar" (confirmação). `(tabs)/_layout` chama `flushPending` ao montar e ao voltar o app ao primeiro plano. Logout, login e cadastro chamam `clearActive()` e `clearPending()` (sessão de outra conta nunca é enviada). A frase de aviso na tela de estudo passa a: "Se o app fechar, você poderá retomar de onde parou."

- [ ] **Step 1: Testes:** `pauseAtSave` com o relógio correndo gera snapshot pausado com o acumulado até `savedAt`; salvar/carregar/limpar com o mock do `AsyncStorage`; `flushPending`: sucesso remove, 422 remove (definitivo), erro de rede mantém, 429 mantém, dois itens enviados na ordem, uma passada só; `clearPending` esvazia; tela: falha de rede mostra "Salvar depois", que enfileira e volta; banner aparece com snapshot e some ao descartar (com confirmação); "Retomar" abre `estudar` com `resume=1` e o relógio mostra o tempo acumulado **sem** correr; logout limpa fila e snapshot.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: sessao de estudo sobrevive ao fechamento e fila de pendentes"`.

---

### Task 19: Documentação e verificação final

**Files:** Create `docs/decisoes/0007-produtividade-sequencia-metas-e-foco.md`, `docs/modo-foco-nativo.md`; modify `CLAUDE.md`, `docs/decisoes/0006-aprender-metricas-e-biblioteca.md` (limites que a Fase 3 resolveu).

- [ ] **Step 1: Docs.** ADR 0007: definições (dia local, dia ativo, sequência atual e maior, meta, cumprimento, dificuldade, dias para a prova, foco), decisões (sequência opt-in na tela mas sempre registrada; `exams` como fonte única e `enrollments.exam_date` aposentada; meta global ≠ `daily_minutes`; atividade gravada na escrita com o fuso do momento; fila local e snapshot), limites conhecidos (lembrete só no celular e não verificado em aparelho; sem módulo nativo; vibração só do `Vibration` do RN; sessão perdida se o aparelho for desligado entre os snapshots de 15 s; fila apagada ao trocar de conta). `docs/modo-foco-nativo.md`: Android (Não perturbe via `NotificationManager` com acesso à política, fixar tela com `startLockTask`, bloqueio de apps por Acessibilidade/UsageStats e as restrições da Play Store), iOS (Family Controls/ManagedSettings, entitlement aprovado pela Apple, módulo Swift, não roda no Expo Go nem no simulador), web (só Wake Lock e detectar aba em segundo plano), e o que falta para fazer. CLAUDE.md: estado (Fase 3 pronta; próxima Fase 4 Rede), lista de mini-planos com este arquivo, estrutura nova da aba Você e do foco, comandos (nenhum novo), dependências novas.
- [ ] **Step 2: Suítes completas.** `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/alembic upgrade head && .venv/bin/alembic check`; `cd apps/mobile && npx jest && npx tsc --noEmit`.
- [ ] **Step 3: Migration em dado real.** `downgrade -1` e `upgrade head` no banco de dev com os usuários de teste; contagens de linhas iguais e `activity_days` preenchida a partir das tentativas e sessões existentes (conferir a olho um dia local de uma tentativa feita à noite).
- [ ] **Step 4: Teste manual no navegador** (API em 8001 com `CORS_ORIGINS` da porta do Expo; Expo em 8082 sem `CI=1`; **não encerrar 8000/8081**): conta nova → onboarding com data → Você mostra perfil, meta "0 de 20 min", Hoje com a prova; editar perfil (nome, usuário repetido → erro, bio); cadastrar segunda prova em outra matéria em Provas, ver "Anteriores" e remover; Configurações: meta 10, ligar sequência, lembrete mostra a explicação da web, "Usar o fuso deste aparelho"; Aprender → "Começar estudo": Livre por ≥ 1 min e conferir meta/horas/sequência; Personalizado de 5 min até concluir (tela "Concluído"); Pomodoro: encerrar mostra a confirmação; responder 5 questões e ver o dia ativo no calendário; Estatísticas nos três períodos; recarregar a página durante uma sessão: na web os tokens ficam em memória e recarregar desloga, e o login limpa o snapshot, então **não** deve haver banner (comportamento esperado, anotar); tema escuro nas telas novas; sair da conta.
- [ ] **Step 5:** `git add docs CLAUDE.md && git commit -m "docs: decisoes da fase 3 e CLAUDE.md atualizado"`.
- [ ] **Step 6:** Relatar o que passou, o que **não** foi verificado (aparelho real, lembrete agendado de verdade, vibração, tela ligada, `AppState` em celular, notificações no Expo Go, retomada de sessão após fechar o app) e os desvios. Não fazer merge sem pedido.

---

## Pendências fora do código (informar, não resolver)

- Aprovação do entitlement Family Controls pela Apple e conta Apple Developer (bloqueio de apps no iOS).
- *Development build* (EAS) para o módulo nativo de foco no Android/iOS.
- Os lembretes e o modo foco só foram verificados na web; é preciso testar em Android e iOS reais antes de divulgar.
- Parecer jurídico sobre consentimento parental e moderação seguem pendentes antes da Fase 4 (Rede).
