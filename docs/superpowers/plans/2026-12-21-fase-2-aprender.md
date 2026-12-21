# Fase 2 — Aprender: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transformar a aba Aprender no gerenciador individual do estudo: cartões das matérias do estudante (progresso, horas, acerto), adicionar matéria com busca dinâmica e "Outros" (matéria própria com assuntos e questões próprias), dashboard por matéria (Visão geral com gráficos e filtro de período, Questões, Materiais) e cronômetro livre que registra horas reais. Todo indicador vem do banco; sem dado, estado vazio.

**Architecture:** Backend em dois grupos aditivos. **Parte A** (Tasks 1–14): colunas/tabelas novas (`questions.created_by`, `saved_questions`, `study_sessions`), um módulo de leitura `modules/learn/` (cartões, visão geral, questões por escopo, histórico) e endpoints de escrita nos módulos donos (`questions`, `study`, `subjects`). **Parte B** (Tasks 15–20): `materials`/`flashcards` e upload de arquivos sobre o `Storage` da Fase 1. Mobile: o dashboard é `aprender/[subjectId]/index.tsx` com `SegmentedControl` (Visão geral · Questões · Materiais), cada seção em `features/aprender/`; gráficos próprios em `react-native-svg`/`View`.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, pytest (apps/api); Expo SDK 58, Expo Router, TanStack Query, Jest + Testing Library (apps/mobile); `react-native-svg` (já instalado); novas: `expo-document-picker`, `expo-image-picker` (Task 19).

**Spec:** `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (seções 5, 6 e 10 "Fase 2"). Fase 1 já está na `master`.

## Global Constraints

- Idioma de textos, commits e comentários: pt-BR. Commits no padrão do repositório (`api: …`, `mobile: …`, `docs: …`) e terminados com `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Migrations só aditivas e reversíveis, com **constraints nomeadas** (o `downgrade` precisa funcionar); rodar `alembic upgrade head`, `downgrade -1`, `upgrade head` e `alembic check` ("No new upgrade operations detected") em cada migration. Fazer `pg_dump` do banco de dev antes da primeira migration.
- Backend em `apps/api`: Python 3.12, testes com `.venv/bin/pytest` (neste ambiente `uv run` falha dentro de scripts), `.venv/bin/ruff check .` e `ruff format`; linha ≤ 100. Scripts: `.venv/bin/python`.
- Mobile em `apps/mobile`: `npx jest`, `npx tsc --noEmit`; alias `@/` = `src/`; testes em `__tests__/`. Na primeira rodada com cache frio algumas suítes podem falhar por tempo; rodar de novo antes de investigar.
- Nenhum botão decorativo e nenhum dado simulado como real. Controle só aparece quando a função existe (por isso Materiais só entra no seletor na Task 18, o botão "Começar estudo" só na Task 12).
- Isolamento: toda consulta de dado do usuário filtra por `user_id`; recurso de outro usuário responde **404** (não revela que existe). Matéria visível = catálogo (`owner_id` NULL) ou própria (`subjects.service.visible_subjects`).
- Matéria própria só recebe assuntos/questões do próprio dono. Questão do banco **nunca** é associada a matéria própria. Catálogo é somente leitura.
- Períodos: `week` = hoje e os 6 dias locais anteriores; `month` = hoje e os 29 anteriores; `all` = sem filtro. "Dia" é sempre o dia local no `users.timezone` (padrão `America/Sao_Paulo`).
- Limites: sessão de estudo 1–43 200 s (12 h); arquivo ≤ 10 MiB; tipos aceitos por **assinatura do conteúdo**: PDF, PNG, JPEG, WebP. Link de material só `http`/`https`.
- Contraste de texto ≥ 4,5:1 e de elementos de gráfico ≥ 3:1 nos dois temas; estado nunca só por cor (sempre rótulo textual). Texto sobre cartão pastel usa `onPastel`/`onPastelMuted`.
- Não tocar em `Renzotheus_ENEM_120_questoes_com_gabarito.txt` (arquivo do usuário, não rastreado). Banco de dev: `.devdb` porta 5434 (subir antes dos testes: `/usr/lib/postgresql/18/bin/pg_ctl -D .devdb/data -o "-p 5434 -k /tmp -c listen_addresses=127.0.0.1" -l .devdb/pg.log start`).

## Definições de métricas (valem para API e telas)

- **Respondidas/certas/erradas** = contagem de **tentativas** (`attempts`) do usuário na matéria, no período. **Acerto** = certas ÷ respondidas (`null` se 0).
- **Acerto na 1ª tentativa** = entre as tentativas do período, as que foram a primeira do usuário naquela questão; `rate = certas ÷ total` (`null` se 0).
- **Progresso** (matéria ou assunto) = questões **distintas** já acertadas ao menos uma vez ÷ questões da matéria/assunto (`null` se não há questões). Independe do período.
- **Horas estudadas** = soma de `study_sessions.studied_seconds`. Total e "últimos 7 dias" ignoram o filtro de período; o gráfico de horas o respeita.

## Desvios do plano geral aprovado (declarados)

- `enrollments.color/icon` **não** entram: a cor continua derivada do nome (`subjectColor`), sem nada que a persista.
- `questions.kind` (discursiva) **não** entra: só múltipla escolha; discursiva chega com os posts da Rede (Fase 4).
- `materials.origin/source_ref/ai_generated` **não** entram: nada as escreve até as Fases 5 e 6 (migration aditiva depois). `flashcards.stage/due_at` **não** entram: não há repetição espaçada de flashcards nesta fase; flashcard pertence à matéria, não a um material.
- `study_sessions` guarda só o necessário ao cronômetro livre (sem `planned_seconds`, `goal`, `focus_level`: Fase 3).
- Busca de matérias ignora acentos e caixa **em Python** (catálogo pequeno); `unaccent`/`pg_trgm` entram com a busca geral da Fase 4.
- Fora da fase (registrado, não esquecido): remover matéria da lista, editar/apagar questão ou assunto próprio, limpar arquivos enviados e não anexados, fila local de sessões de estudo (Fase 3), sessão de estudo sobrevivendo ao fechamento do app (Fase 3).

## Review Focus

1. **Vazamento entre usuários** (IDOR): usuário B lendo/alterando matérias, assuntos, questões, salvos, sessões, materiais, flashcards ou arquivos de A, e anexando `file_id` de A. Resposta esperada: 404. Testes nas Tasks 3, 4, 5, 7, 16 e 17.
2. **Upload malicioso**: arquivo com extensão/`Content-Type` de PDF mas conteúdo PNG ou HTML; vazio; maior que o limite; nome de arquivo com `../`; chave nunca vem do nome enviado. Teste na Task 16.
3. **Link perigoso**: material `link` com `javascript:`, `data:`, `file:` ou sem host é recusado. Teste na Task 17.
4. **Dados vazios e matéria própria**: usuário recém-criado, matéria sem assuntos, assunto sem questões, questões sem tentativas: nenhuma divisão por zero, `null` em vez de `0%` falso, estado vazio na tela. Testes nas Tasks 5, 6, 11, 14.
5. **Fuso e virada de dia**: sessão às 22h30 locais (01h30 UTC do dia seguinte) conta no dia local; período `week` cobre exatamente 7 dias locais. Teste na Task 6.
6. **Sessão de estudo forjada ou repetida**: duração maior que o intervalo, fim no futuro, fim muito antigo, `client_id` repetido (idempotente, sem duplicar horas). Teste na Task 4; falha de rede ao salvar reenvia o mesmo `client_id` (Task 12).
7. **Busca com curingas**: `q="100%"` e `q="_"` em materiais e matérias são texto literal, não padrão. Testes nas Tasks 2 e 17.

---

## Mapa de arquivos

**Backend (criar):** `modules/study/{__init__,models,schemas,router}.py`, `modules/learn/{__init__,schemas,service,router}.py`, `modules/materials/{__init__,models,schemas,router}.py`, `modules/files/{service,router,schemas}.py`, 2 migrations, testes `test_schema_fase2.py`, `test_subject_search.py`, `test_own_questions.py`, `test_study_sessions.py`, `test_learn_cards.py`, `test_learn_overview.py`, `test_learn_questions.py`, `test_schema_biblioteca.py`, `test_files.py`, `test_materials.py`.
**Backend (modificar):** `modules/questions/{models,schemas,router}.py`, `modules/subjects/{schemas,service,router}.py`, `modules/attempts/models.py` (índice), `core/security.py` (token de arquivo), `models.py`, `main.py`, `tests/conftest.py` (diretório de storage temporário).
**Mobile (criar):** `src/ui/{SegmentedControl,BarChart,DonutChart,BarList}.tsx`, `src/lib/{format,stopwatch,upload,useDebouncedValue}.ts`, `src/features/aprender/{OverviewSection,QuestionsSection,MaterialsSection}.tsx`, `src/api/{learn,materials}.ts`, `src/app/(tabs)/aprender/adicionar.tsx`, `src/app/(tabs)/aprender/[subjectId]/estudar.tsx`.
**Mobile (modificar/mover):** `aprender/index.tsx` (cartões), `aprender/[subjectId].tsx` → `aprender/[subjectId]/index.tsx` (`git mv`, caminho entre aspas por causa de `(` e `[`), `ui/theme.tsx` (cores de gráfico), `api/{client,hooks,types}.ts`, `app/sessao.tsx` (salvar questão), `package.json`/`app.json`.

---

## Parte A — Matérias, desempenho e questões

### Task 0: Branch e linha de base

- [ ] **Step 1:** `git checkout -b feat/fase-2-aprender` (a partir da `master`); subir o `.devdb`; `pg_dump` do banco `estudos` para o scratchpad.
- [ ] **Step 2:** Rodar linha de base: `cd apps/api && .venv/bin/pytest -q` (Expected: 107 passed), `ruff check .`; `cd apps/mobile && npx jest` (Expected: 163 passed), `npx tsc --noEmit`.
- [ ] **Step 3:** `git add docs/superpowers/plans/2026-12-21-fase-2-aprender.md && git commit -m "docs: plano da fase 2 (aprender)"`.

---

### Task 1: Esquema da parte A

**Files:**
- Create: `apps/api/src/estudos/modules/study/{__init__,models}.py`, `apps/api/alembic/versions/<id>_aprender_parte_a.py`
- Modify: `modules/questions/models.py`, `modules/attempts/models.py`, `models.py`
- Test: `apps/api/tests/test_schema_fase2.py`

**Interfaces:**
- `Question.created_by: Mapped[UUID | None]` — FK `users.id`, `ondelete="SET NULL"`, index.
- `class SavedQuestion(IdMixin, CreatedAtMixin, Base)` (em `questions/models.py`), tabela `saved_questions`: `user_id` (FK users, CASCADE, index), `question_id` (FK questions, CASCADE), unique `(user_id, question_id)` com nome `saved_questions_user_id_question_id_key`.
- `class StudySession(IdMixin, CreatedAtMixin, Base)` (em `study/models.py`), tabela `study_sessions`: `user_id` (FK users, CASCADE), `subject_id` (FK subjects, CASCADE, index), `started_at`/`ended_at` (`DateTime(timezone=True)`), `studied_seconds` (Integer), `method` (String(20), `server_default="free"`), `client_id` (UUID), unique `(user_id, client_id)` nomeada `study_sessions_user_id_client_id_key`, índice `ix_study_sessions_user_started` em `(user_id, started_at)`.
- `Attempt`: índice `ix_attempts_user_created` em `(user_id, created_at)`.

- [ ] **Step 1: Testes** (`test_schema_fase2.py`, usando `SessionLocal` e o fixture `ana`): `test_saved_question_unique` (duplicata → `IntegrityError`), `test_study_session_client_id_unique_per_user` (mesmo `client_id` para dois usuários é aceito; repetido para o mesmo → `IntegrityError`), `test_question_created_by_nullable` (questão do catálogo sem `created_by`).
- [ ] **Step 2:** `.venv/bin/pytest tests/test_schema_fase2.py -v` → FAIL.
- [ ] **Step 3:** Implementar modelos e registrar em `models.py`. Gerar a migration com `alembic revision --autogenerate`, conferir e **nomear** todas as constraints/índices.
- [ ] **Step 4:** `pytest -q` → PASS; `upgrade head` → `downgrade -1` → `upgrade head` → `alembic check` (Expected: "No new upgrade operations detected"); `ruff`.
- [ ] **Step 5:** `git commit -m "api: esquema da fase 2 (questoes salvas e sessoes de estudo)"`.

---

### Task 2: Busca de matérias

**Files:** Modify `modules/subjects/{schemas,service,router}.py`. Test: `tests/test_subject_search.py`.

**Interfaces:**
- `SubjectOut` ganha `topic_count: int` e `matched_topics: list[str]` (vazia sem `q`).
- `GET /subjects?q=<texto>` — `q` opcional (≤ 100). Em `subjects/service.py`: `async def search_subjects(session, user, q: str | None) -> list[tuple[Subject, int, list[str]]]` — normaliza (NFKD sem marcas, `casefold`, espaços aparados); casa por substring no nome da matéria **ou** em algum assunto; devolve até 5 `matched_topics` quando o casamento foi por assunto. `q` vazio/só espaços = sem filtro.

- [ ] **Step 1: Testes:** `test_search_ignores_accents_and_case` (`q="matematica"` acha "Matemática"); `test_search_matches_topic_and_reports_it` (`q="CONDICIONAL"` devolve Probabilidade com `matched_topics == ["Probabilidade condicional"]`); `test_search_never_returns_other_users_subjects` (matéria própria de Bia não aparece para Ana); `test_no_query_lists_all_visible_with_topic_count`; `test_blank_query_is_no_filter`; `test_wildcards_are_literal` (`q="%"` e `q="_"` → lista vazia; nenhuma matéria tem esses caracteres).
- [ ] **Step 2:** FAIL. **Step 3:** implementar (duas consultas — matérias visíveis e assuntos — filtro em Python). **Step 4:** `pytest -q` e `ruff`. **Step 5:** `git commit -m "api: busca de materias por nome e assunto"`.

---

### Task 3: Questões próprias e questões salvas

**Files:** Modify `modules/questions/{schemas,router}.py`. Test: `tests/test_own_questions.py`.

**Interfaces:**
- `QuestionIn(topic_id: UUID, statement: str, choices: list[str], correct_answer: str, short_solution: str, step_solution: str | None = None)`. Validação: enunciado 1–4000; 2–8 alternativas, cada uma 1–500 após `strip`, **sem duplicatas** (comparação normalizada); `correct_answer` ∈ alternativas; solução curta 1–2000.
- `POST /questions` → 201 `QuestionOut` (sem gabarito). Grava `source="Autoral (usuário)"`, `license=None`, `created_by=user.id`. O assunto precisa ser de matéria **própria** do usuário: assunto/matéria inexistente ou de outro usuário → 404; de matéria do catálogo → 403.
- `PUT /questions/{id}/saved` → 204 (idempotente); `DELETE /questions/{id}/saved` → 204 (idempotente). Questão não visível ao usuário → 404.

- [ ] **Step 1: Testes:** `test_create_own_question_and_practice_it` (cria, aparece em `GET /questions?topic_id=`, `POST /attempts` responde certo/errado e `GET /questions/{id}/solution` funciona depois); `test_cannot_add_question_to_catalog_topic` (403); `test_other_users_topic_is_404`; `test_other_user_cannot_see_or_attempt_own_question` (404 em `GET /questions/{id}` e `POST /attempts`); `test_invalid_question_payloads` (parametrizado → 422: 1 alternativa, 9, duplicada por caixa/espaço, alternativa em branco, gabarito fora das alternativas, enunciado vazio); `test_save_is_idempotent_and_per_user` (PUT ×2 → 1 linha; DELETE ×2 → 204; salvo de Ana não conta para Bia); `test_save_invisible_question_is_404`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: questoes proprias e questoes salvas"`.

---

### Task 4: Sessões de estudo

**Files:** Create `modules/study/{schemas,router}.py`; modify `main.py`. Test: `tests/test_study_sessions.py`.

**Interfaces:**
- `StudySessionIn(client_id: UUID, subject_id: UUID, started_at: datetime, ended_at: datetime, studied_seconds: int)`; `StudySessionOut(id, subject_id, started_at, ended_at, studied_seconds)`.
- `POST /study-sessions` → **201** ao criar; **200** com a sessão original se o par (usuário, `client_id`) já existe (não duplica, mesmo que o corpo difira). Matéria não visível → 404. Rate limit `rate_limit("study", 60, 60)`.
- Regras (422): datas **com fuso**; `ended_at > started_at`; `1 ≤ studied_seconds ≤ 43200`; `studied_seconds ≤ (ended_at − started_at) + 5 s`; `ended_at ≤ agora + 60 s`; `ended_at ≥ agora − 7 dias`.

- [ ] **Step 1: Testes:** `test_creates_session` (201 e corpo); `test_replay_returns_same_session_without_duplicating` (200, mesmo `id`, 1 linha, horas não dobram); `test_rejects_naive_datetimes`, `test_rejects_duration_longer_than_interval`, `test_rejects_future_end`, `test_rejects_too_old`, `test_rejects_zero_negative_and_over_12h` (parametrizados); `test_other_users_subject_is_404`; `test_same_client_id_for_two_users_is_allowed`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar com `insert ... on_conflict_do_nothing` + releitura para detectar replay. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: sessoes de estudo idempotentes"`.

---

### Task 5: Cartões de matéria (`GET /learn/subjects`)

**Files:** Create `modules/learn/{__init__,schemas,service,router}.py`; modify `main.py`. Test: `tests/test_learn_cards.py`.

**Interfaces:**
- `SubjectCard(subject_id, name, is_catalog, exam_date, daily_minutes, topic_count, studied_seconds, answered, correct, accuracy: float | None, progress: float | None)`.
- `GET /learn/subjects` → `list[SubjectCard]` das matérias em que o usuário tem `enrollment`, ordenadas por nome. Em `learn/service.py`: `async def subject_cards(session, user) -> list[SubjectCard]`. Definições conforme "Definições de métricas".

- [ ] **Step 1: Testes** (fixtures `catalog`, `ana`, `bia`; criar matrícula via `PUT /enrollments`): `test_only_enrolled_subjects`; `test_new_user_card_has_null_accuracy_and_zero_progress` (`accuracy is None`, `progress == 0.0`, `answered == 0`); `test_custom_subject_without_questions_has_null_progress`; `test_counts_and_accuracy_after_attempts` (1 certa + 1 errada em questões distintas de 3 → `answered==2`, `correct==1`, `accuracy==0.5`, `progress==1/3`); `test_progress_counts_distinct_questions` (acertar a mesma questão 2× não aumenta o progresso); `test_studied_seconds_sums_sessions`; `test_cards_ignore_other_users_data`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (consultas agregadas por matéria, sem N+1). **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: cartoes de materia com progresso, horas e acerto"`.

---

### Task 6: Visão geral da matéria (`GET /learn/subjects/{id}/overview`)

**Files:** Modify `modules/learn/{schemas,service,router}.py`. Test: `tests/test_learn_overview.py`.

**Interfaces:**
- `GET /learn/subjects/{subject_id}/overview?period=week|month|all` (padrão `week`; outro valor → 422). Matéria não visível → 404 (precisa ser visível, não necessariamente matriculada).
- `SubjectOverview(period, studied_seconds_total, studied_seconds_last_7d, answered, correct, incorrect, accuracy, first_try: FirstTry{total, correct, rate|None}, topics: list[TopicOverview{topic_id, name, answered, correct, accuracy|None, progress|None}], series: Series{granularity: "day"|"month", points: list[{date: "YYYY-MM-DD", seconds}]})`.
- `async def build_overview(session, user, subject, period, now: datetime) -> SubjectOverview` — `now` injetável para testar fuso. Série: `week`/`month` → 7/30 pontos de dia, mais antigo primeiro, **zerados** onde não houve sessão; `all` → buckets mensais (`YYYY-MM-01`) do mês da primeira sessão até o mês atual (lista vazia se não há sessão). Todos os assuntos da matéria aparecem em `topics` (sem tentativa: `answered=0`, `accuracy=None`), ordenados por nome. Sessão conta no dia local de `started_at`.

- [ ] **Step 1: Testes:** `test_empty_user_has_nulls_and_zero_series` (`accuracy is None`, `first_try.rate is None`, série zerada com 7 pontos); `test_counts_by_period` (tentativa de 10 dias atrás: fora de `week`, dentro de `month` e `all`); `test_studied_totals_ignore_period` (`studied_seconds_total` e `_last_7d` iguais em qualquer período); `test_first_try_only_counts_first_attempt_per_question`; `test_topics_include_unattempted_topics`; `test_series_uses_user_timezone` (chamando `build_overview` direto com `now` fixo e sessão iniciada às 01h30 UTC → conta no dia anterior em `America/Sao_Paulo`; depois com `timezone="UTC"` conta no próprio dia); `test_week_has_exactly_7_local_days`; `test_all_period_buckets_by_month`; `test_invalid_period_is_422`; `test_other_users_subject_is_404`; `test_custom_subject_without_topics` (`topics == []`).
- [ ] **Step 2:** FAIL. **Step 3:** implementar com agregações SQL (`timezone(user.timezone, started_at)::date`), preenchimento de zeros em Python. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: visao geral da materia por periodo"`.

---

### Task 7: Questões por escopo e histórico de tentativas

**Files:** Modify `modules/learn/{schemas,service,router}.py`. Test: `tests/test_learn_questions.py`.

**Interfaces:**
- `GET /learn/subjects/{subject_id}/questions?scope=all|new|wrong|saved&topic_id=&limit=20` → `list[ScopedQuestion{id, topic_id, topic_name, statement, choices, source, license, saved: bool}]` (sem gabarito). `scope`: `new` = sem tentativa do usuário; `wrong` = a **última** tentativa do usuário na questão foi errada; `saved` = em `saved_questions`; padrão `all`. `topic_id` precisa ser da matéria (senão 404); `limit` 1–100 (senão 422); ordem estável por `id`.
- `GET /learn/subjects/{subject_id}/attempts?limit=50&offset=0` → `list[AttemptItem{id, question_id, topic_name, statement, answer, is_correct, created_at}]`, mais recente primeiro; `statement` truncado em 140 caracteres com `…`; `limit` 1–100, `offset ≥ 0`.

- [ ] **Step 1: Testes:** `test_scope_new_excludes_attempted`; `test_scope_wrong_uses_latest_attempt` (errou e depois acertou → fora; acertou e depois errou → dentro); `test_scope_saved_and_saved_flag`; `test_topic_filter_and_foreign_topic_404`; `test_limit_bounds_422`; `test_custom_subject_never_lists_catalog_questions` (matéria própria vazia → `[]`); `test_other_users_subject_is_404`; `test_history_order_truncation_and_isolation` (só tentativas do usuário e da matéria; mais recente primeiro; `…` em enunciado longo); `test_history_pagination`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (subconsulta/`DISTINCT ON` para "última tentativa"). **Step 4:** `pytest -q`, `ruff` — fim do backend da parte A. **Step 5:** `git commit -m "api: questoes por escopo e historico de tentativas"`.

---

### Task 8: Componentes de gráfico e seletor

**Files:**
- Create: `src/ui/{SegmentedControl,BarChart,DonutChart,BarList}.tsx`
- Modify: `src/ui/theme.tsx` (`Colors.chart`)
- Test: `__tests__/charts.test.tsx`, `__tests__/theme.test.tsx`

**Interfaces:**
- `Colors.chart: { bar: string; right: string; wrong: string }` — valores por tema com contraste ≥ 3:1 contra `background` **e** `surface` nos dois temas (teste no `theme.test.tsx`).
- `SegmentedControl<T extends string>({ options: { value: T; label: string }[]; value: T; onChange: (v: T) => void })` — itens com `accessibilityRole="tab"` e `accessibilityState.selected`.
- `BarChart({ points: { label: string; value: number }[]; format: (v: number) => string; emptyMessage: string })` — se todos os valores são 0, mostra só `emptyMessage`. Resumo em `accessibilityLabel` ("Segunda 20 min, Terça 0 min, …").
- `DonutChart({ correct: number; incorrect: number; emptyMessage: string })` — centro com o percentual em texto e legenda textual "Certas N · Erradas M"; total 0 → `emptyMessage`.
- `BarList({ items: { label: string; value: number | null; detail?: string }[]; emptyMessage: string })` — barra horizontal por item; `value: null` mostra "sem dados" em texto.

- [ ] **Step 1: Testes:** `SegmentedControl` chama `onChange` e marca só a opção atual como selecionada; `BarChart` com dados mostra rótulos e o `accessibilityLabel` com os valores; com tudo zero mostra `emptyMessage` e nenhuma barra; `DonutChart` 3 certas/1 errada mostra "75%" e a legenda; total 0 mostra `emptyMessage`; `BarList` com `null` mostra "sem dados"; todos renderizam no tema escuro; contraste de `chart.*` ≥ 3:1 (claro e escuro).
- [ ] **Step 2:** FAIL. **Step 3:** implementar (barras com `View`, rosca com `react-native-svg`). **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: seletor e graficos reutilizaveis"`.

---

### Task 9: Aprender — cartões das matérias e reestrutura de rotas

**Files:**
- Create: `src/lib/format.ts`, `src/api/learn.ts`
- Move: `git mv "src/app/(tabs)/aprender/[subjectId].tsx" "src/app/(tabs)/aprender/[subjectId]/index.tsx"`
- Modify: `src/app/(tabs)/aprender/index.tsx`, `src/api/types.ts`, `__tests__/praticar.test.tsx`
- Test: `__tests__/format.test.ts`, `__tests__/praticar.test.tsx`

**Interfaces:**
- `formatDuration(seconds: number): string` — `< 60` → `"0 min"`; `< 3600` → `"N min"`; senão `"H h MM min"` (`3720` → `"1 h 02 min"`).
- `type SubjectCard` em `types.ts` espelhando a Task 5; `useSubjectCards()` em `api/learn.ts` (`GET /learn/subjects`).
- Tela: título "Aprender"; botão `accessibilityLabel="Adicionar matéria"` (ícone `Plus`) → `/aprender/adicionar`; botão "Caderno de erros" mantido; um cartão por matéria matriculada (cor `subjectColor`, texto `onPastel`) com nome, `ProgressRing` do **progresso**, "`{formatDuration}` estudados" e "Acerto N%" ou "Sem tentativas"; `accessibilityLabel` do cartão resume tudo. Sem matéria matriculada: `EmptyState` + o botão de adicionar. O destino do cartão continua `/aprender/[subjectId]`.

- [ ] **Step 1: Testes:** `formatDuration` (0, 59, 60, 3599, 3600, 3720); tela: mostra só os cartões devolvidos por `/learn/subjects`, "Sem tentativas" quando `accuracy` é `null`, "Acerto 50%" quando `0.5`, anel "—" quando `progress` é `null`; botão "Adicionar matéria" navega para `/aprender/adicionar`; erro da API mostra `ErrorState`; tema escuro sem perda de contraste (texto `onPastel`).
- [ ] **Step 2:** FAIL. **Step 3:** mover o arquivo, implementar, adaptar `praticar.test.tsx` (a tela de assuntos continua funcionando no novo caminho até a Task 11). Se `lib/accuracy.ts` ficar sem uso, removê-lo junto com seus testes. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: aprender com cartoes de progresso, horas e acerto"`.

---

### Task 10: Adicionar matéria (busca, catálogo e "Outros")

**Files:**
- Create: `src/app/(tabs)/aprender/adicionar.tsx`, `src/lib/useDebouncedValue.ts`
- Modify: `src/api/hooks.ts` (`useSubjectSearch`, `useCreateSubject`), `src/api/types.ts` (`Subject` ganha `topic_count`, `matched_topics`)
- Test: `__tests__/adicionar.test.tsx`

**Interfaces:**
- `useDebouncedValue<T>(value: T, ms: number): T`.
- `useSubjectSearch(q: string)` → `GET /subjects?q=` (omite `q` se vazio); `useCreateSubject()` → `POST /subjects {name}`.
- Tela: campo "Buscar matéria ou assunto" (debounce 300 ms); lista de resultados com nome, contagem de assuntos e, se houve casamento por assunto, "Assunto: …"; matérias já matriculadas aparecem marcadas "Adicionada" e **não** são acionáveis; tocar numa matéria faz `PUT /enrollments/{id}` com `{exam_date: null, daily_minutes: 20}` e `router.replace` para `/aprender/[subjectId]`. Busca sem resultado: "Nenhuma matéria encontrada. Use Outros para criar a sua." Seção **"Outros"**: botão "Criar minha matéria" abre o campo "Nome da matéria" → `POST /subjects` e depois `PUT /enrollments`; nome em branco mostra erro local sem chamar a API; falha de rede mostra `ErrorText`.

- [ ] **Step 1: Testes:** digitar chama a API com `q` só depois do debounce (fake timers); matéria já adicionada não dispara matrícula; tocar numa matéria nova chama `PUT /enrollments/{id}` e navega; "Assunto: …" aparece quando `matched_topics` vem preenchido; sem resultado mostra a mensagem; fluxo Outros chama `POST /subjects` depois `PUT /enrollments` na ordem; nome em branco → mensagem e nenhuma chamada; erro de API → mensagem.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: adicionar materia com busca, catalogo e outros"`.

---

### Task 11: Dashboard da matéria — estrutura e Visão geral

**Files:**
- Create: `src/features/aprender/{OverviewSection,QuestionsSection}.tsx`
- Modify: `src/app/(tabs)/aprender/[subjectId]/index.tsx`, `src/api/learn.ts` (`useOverview`), `src/api/types.ts`
- Test: `__tests__/dashboard.test.tsx`, `__tests__/praticar.test.tsx`

**Interfaces:**
- `useOverview(subjectId: string, period: "week" | "month" | "all")` → `GET /learn/subjects/{id}/overview?period=`.
- `index.tsx`: botão Voltar, nome da matéria (do cartão), `SegmentedControl` com **Visão geral** e **Questões** (Materiais só na Task 18). `QuestionsSection` nasce com o conteúdo atual da tela de assuntos (extraído sem mudar comportamento); a Task 13 o substitui.
- `OverviewSection`: cartões "Horas estudadas" (total) e "Últimos 7 dias" (`formatDuration`); chips Semana · Mês · Tudo (padrão Semana); indicadores Respondidas, Certas, Erradas, Acerto, "Acerto na 1ª tentativa" (`—` quando `null`); `BarChart` de tempo por dia/mês (rótulos de dia da semana ou `MM/AA`); `DonutChart` certas × erradas; `BarList` de acerto por assunto com progresso no `detail`. Estados vazios por bloco: sem tentativas → "Resolva questões para ver seu desempenho." (no lugar do donut e da lista); série zerada → "Nenhum tempo registrado neste período."; matéria sem assuntos → "Esta matéria ainda não tem assuntos." Nenhum número inventado.

- [ ] **Step 1: Testes:** renderiza os valores do overview mockado (horas, respondidas, certas, erradas, "75%", `—` para 1ª tentativa nula); trocar o chip para Mês refaz a chamada com `period=month`; overview vazio mostra os três estados vazios e nenhum percentual; erro → `ErrorState` com tentar de novo; alternar para "Questões" mostra a lista de assuntos existente (teste antigo migrado); tema escuro renderiza.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: dashboard da materia com visao geral e graficos"`.

---

### Task 12: Começar estudo (cronômetro livre)

**Files:**
- Create: `src/lib/stopwatch.ts`, `src/app/(tabs)/aprender/[subjectId]/estudar.tsx`
- Modify: `src/app/(tabs)/aprender/[subjectId]/index.tsx` (botão "Começar estudo"), `src/api/learn.ts` (`useSaveStudySession`)
- Test: `__tests__/stopwatch.test.ts`, `__tests__/estudar.test.tsx`

**Interfaces:**
- `lib/stopwatch.ts` (puro): `type Stopwatch = { startedAt: number | null; runningSince: number | null; accumulatedMs: number }`; `initial(): Stopwatch`; `start(s, nowMs)`, `pause(s, nowMs)`, `resume(s, nowMs)`, `elapsedSeconds(s, nowMs): number` (tempo pausado **não** conta; usa diferença de relógio, não contagem de ticks); `newClientId(): string` (UUID v4: `crypto.randomUUID` se existir, senão gerado a partir de `Math.random`).
- `useSaveStudySession()` → `POST /study-sessions {client_id, subject_id, started_at, ended_at, studied_seconds}`; ao sucesso invalida as consultas `learn`.
- Tela `estudar.tsx`: cronômetro `mm:ss` (ou `h:mm:ss`), botões "Iniciar" → "Pausar"/"Retomar" → "Encerrar e salvar". `MIN_SAVE_SECONDS = 60`: abaixo disso mostra "Sessões com menos de 1 minuto não são salvas." e não chama a API (oferece "Descartar"). Falha ao salvar mantém o estado e o **mesmo** `client_id` no reenvio. O dashboard ganha o botão destacado "Começar estudo". Limitação documentada: fechar o app durante a sessão a perde (fila local na Fase 3).

- [ ] **Step 1: Testes:** `stopwatch` — decorrido soma só o tempo rodando (inicia 0 s, pausa em 30 s, retoma em 100 s, lê em 130 s → 60 s), `pause` repetido é inócuo, `newClientId` tem formato UUID; tela (fake timers, `Date.now` controlado) — encerrar com 61 s chama `POST /study-sessions` com `studied_seconds=61`, `started_at ≤ ended_at` e o `subject_id` da rota; menos de 60 s não chama a API e mostra a mensagem; falha na primeira tentativa e sucesso na segunda reenviam o mesmo `client_id`; botão "Começar estudo" existe no dashboard e navega para a tela.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: cronometro livre que registra horas de estudo"`.

---

### Task 13: Questões da matéria (escopos, filtro, histórico, salvas)

**Files:**
- Modify: `src/features/aprender/QuestionsSection.tsx`, `src/api/learn.ts` (`useScopedQuestions`, `useToggleSaved`, `useAttemptHistory`), `src/api/types.ts`, `src/app/sessao.tsx`
- Test: `__tests__/questions-section.test.tsx`, `__tests__/sessao.test.tsx`

**Interfaces:**
- Hooks: `useScopedQuestions(subjectId, scope: "new"|"wrong"|"saved"|"all", topicId?: string)`; `useToggleSaved()` → `PUT`/`DELETE /questions/{id}/saved` (conforme o estado atual) e invalida as listas; `useAttemptHistory(subjectId)` com "Ver mais" (offset de 20 em 20).
- `QuestionsSection`: chips de escopo **Novas · Erradas · Salvas · Todas** (padrão Novas); chips de assunto ("Todos" + assuntos da matéria); lista com enunciado resumido, assunto e botão "Salvar"/"Remover dos salvos" (rótulo textual); botão "Resolver" inicia `/sessao` com a fila dos itens listados (`kind: "new"`); mensagens vazias por escopo ("Nenhuma questão nova.", "Nenhum erro por revisar.", "Nenhuma questão salva.", "Esta matéria ainda não tem questões."); bloco **Histórico de tentativas** com "Certa"/"Errada" em texto, assunto e data; atalho "Caderno de erros" (`/aprender/erros`).
- `sessao.tsx`: depois de responder, botão "Salvar questão"/"Remover dos salvos" no painel de feedback.

- [ ] **Step 1: Testes:** trocar escopo refaz a chamada com `scope=`; filtro de assunto envia `topic_id`; vazio por escopo mostra a mensagem certa; "Resolver" navega com a fila exata (`questionId`, `topicName`, `kind`); salvar chama `PUT` e, ao alternar, `DELETE`; histórico mostra "Certa"/"Errada" e "Ver mais" pede `offset=20`; na sessão, "Salvar questão" chama `PUT /questions/{id}/saved`; erro → `ErrorState`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: questoes da materia por escopo, historico e salvas"`.

---

### Task 14: Conteúdo próprio em matéria "Outros"

**Files:**
- Modify: `src/features/aprender/QuestionsSection.tsx`, `src/api/learn.ts` (`useCreateTopic`, `useCreateQuestion`), `src/api/types.ts`
- Test: `__tests__/own-content.test.tsx`

**Interfaces:**
- Só aparece quando o cartão da matéria tem `is_catalog === false`. Seção "Meu conteúdo": campo "Novo assunto" + "Adicionar assunto" (`POST /subjects/{id}/topics`); formulário "Nova questão": escolher assunto (chips), "Enunciado", 2 a 6 alternativas (adicionar/remover), marcar a correta (chip "Correta", rótulo textual), "Solução curta", "Passo a passo" (opcional) → `POST /questions`. Validação local antes de enviar (assunto escolhido, ≥ 2 alternativas não vazias, correta marcada); erros do servidor viram `ErrorText`.
- Matéria própria sem assuntos mostra "Adicione um assunto e suas questões para começar." e **nenhuma** questão do banco.

- [ ] **Step 1: Testes:** não aparece em matéria do catálogo; aparece em matéria própria; adicionar assunto chama o endpoint e atualiza a lista; formulário sem correta marcada mostra mensagem e não chama a API; payload enviado tem `topic_id`, `choices` sem vazias, `correct_answer` igual a uma alternativa; matéria própria vazia mostra a orientação e nenhuma questão listada.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: assuntos e questoes proprias em materia outros"`.

**Ponto de verificação da Parte A:** suítes completas verdes (`pytest`, `ruff`, `npx jest`, `tsc`) antes de iniciar a Parte B.

---

## Parte B — Biblioteca pessoal e arquivos

### Task 15: Esquema da parte B

**Files:** Create `modules/materials/{__init__,models}.py`, `alembic/versions/<id>_biblioteca.py`; modify `models.py`. Test: `tests/test_schema_biblioteca.py`.

**Interfaces:**
- `class Material(IdMixin, CreatedAtMixin, Base)`, tabela `materials`: `user_id` (FK users, CASCADE), `subject_id` (FK subjects, CASCADE), `kind` (String(10), `CheckConstraint("kind IN ('note','link','pdf','image')", name="ck_materials_kind")`), `title` (String(200)), `body` (Text, nulo), `url` (String(2000), nulo), `file_id` (FK files, `ondelete="SET NULL"`, nulo); índice `ix_materials_user_subject` em `(user_id, subject_id)`.
- `class Flashcard(IdMixin, CreatedAtMixin, Base)`, tabela `flashcards`: `user_id`, `subject_id`, `front` (Text), `back` (Text); índice `ix_flashcards_user_subject`.

- [ ] **Step 1: Testes:** `test_material_roundtrip`; `test_material_kind_check` (kind inválido → `IntegrityError`); `test_deleting_subject_cascades_materials_and_flashcards`; `test_file_set_null_on_delete`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar + migration com constraints nomeadas. **Step 4:** `pytest -q`; `upgrade → downgrade -1 → upgrade → alembic check`; `ruff`. **Step 5:** `git commit -m "api: esquema da biblioteca (materiais e flashcards)"`.

---

### Task 16: Upload e acesso a arquivos

**Files:** Create `modules/files/{service,schemas,router}.py`; modify `core/security.py`, `main.py`, `tests/conftest.py` (`STORAGE_LOCAL_DIR` apontando para `tempfile.mkdtemp` **antes** de importar o app). Test: `tests/test_files.py`.

**Interfaces:**
- `files/service.py`: `MAX_UPLOAD_BYTES = 10 * 1024 * 1024`; `sniff(data: bytes) -> tuple[str, str] | None` → `(mime, ext)` por assinatura: `%PDF-` → `application/pdf`/`pdf`; `\x89PNG\r\n\x1a\n` → `image/png`/`png`; `\xff\xd8\xff` → `image/jpeg`/`jpg`; `RIFF....WEBP` → `image/webp`/`webp`.
- `core/security.py`: `create_file_token(file_id: UUID, minutes: int = 5) -> str` (`typ="file"`), `decode_file_token(token: str) -> UUID | None`. `decode_access_token` já rejeita `typ != "access"`.
- `POST /files` (multipart, campo `file`, `rate_limit("upload", 30, 60)`) → 201 `FileOut{id, mime, size_bytes}`. Lê no máximo `MAX_UPLOAD_BYTES + 1` bytes; vazio → 400; acima do limite → 413; assinatura desconhecida → 415. Tipo vem **da assinatura**, nunca do `Content-Type` nem da extensão enviados. Chave de storage: `f"{user.id}/{uuid4()}.{ext}"`; grava `sha256` e `size_bytes`.
- `GET /files/{id}/link` (dono) → `{"path": "/files/{id}/content?token=…", "expires_in": 300}`; arquivo de outro usuário → 404.
- `GET /files/{id}/content?token=` (sem cabeçalho de autorização): token `file` válido **e** `sub == id`, senão 401; devolve os bytes com `Content-Type` salvo, `Content-Disposition: inline; filename="arquivo.<ext>"`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.

- [ ] **Step 1: Testes:** `test_sniff_signatures` (os quatro tipos + `b"<html>"` → `None` + `b""` → `None`); `test_upload_pdf_ok_and_bytes_in_storage`; `test_png_named_pdf_is_stored_as_png` (nome e `Content-Type` mentirosos são ignorados); `test_html_posing_as_image_is_415`; `test_empty_is_400`; `test_over_limit_is_413` (com `monkeypatch` reduzindo `MAX_UPLOAD_BYTES`); `test_filename_with_traversal_does_not_affect_key` (chave casa `^<uuid-do-usuario>/<uuid>\.pdf$`); `test_link_and_content_roundtrip`; `test_other_users_file_link_is_404`; `test_content_requires_valid_token` (sem token, token de outro arquivo, expirado, e **token de acesso** usado como token de arquivo → 401); `test_file_token_is_not_an_access_token` (usar um token de arquivo em `Authorization` → 401); `test_upload_is_rate_limited` (31ª → 429); `test_content_headers` (`nosniff`, `inline`).
- [ ] **Step 2:** FAIL. **Step 3:** implementar usando `get_storage()` da Fase 1. **Step 4:** `pytest -q`, `ruff`. **Step 5:** `git commit -m "api: upload de arquivos validado por assinatura e acesso por link assinado"`.

---

### Task 17: Materiais e flashcards

**Files:** Create `modules/materials/{schemas,router}.py`; modify `main.py`. Test: `tests/test_materials.py`.

**Interfaces:**
- `MaterialIn(subject_id, kind, title: 1–200, body: str | None ≤ 20000, url: str | None ≤ 2000, file_id: UUID | None)`; `MaterialOut(id, subject_id, kind, title, body, url, file_id, created_at)`.
- Regras por `kind` (422 quando violadas): `note` → `body` não vazio, sem `url`/`file_id`; `link` → `url` `http`/`https` com host (recusa `javascript:`, `data:`, `file:`, `ftp:`, sem host), sem `body`/`file_id`; `pdf` → `file_id` de arquivo **do usuário** com `mime == application/pdf`; `image` → `file_id` do usuário com mime `image/*`. Arquivo de outro usuário → 404; arquivo já usado por outro material → 409. Matéria precisa ser visível (senão 404).
- `GET /materials?subject_id=&q=&kind=` (só do usuário, mais recente primeiro, máx. 100; `q` busca em título e corpo, `%`/`_`/`\` literais). `DELETE /materials/{id}` (dono; 404 caso contrário) apaga a linha, o `File` e os bytes do storage (falha ao apagar bytes não desfaz a exclusão).
- `FlashcardIn(subject_id, front: 1–500, back: 1–2000)`, `FlashcardOut(id, subject_id, front, back, created_at)`; `POST /flashcards`, `GET /flashcards?subject_id=&q=`, `DELETE /flashcards/{id}` com as mesmas regras de isolamento e busca literal.

- [ ] **Step 1: Testes:** `test_create_note_link_pdf_image`; `test_link_scheme_validation` (parametrizado: `javascript:alert(1)`, `data:text/html,x`, `file:///etc/passwd`, `ftp://x`, `http://`, `https:///x` → 422; `https://exemplo.com/a?b=1` → 201); `test_kind_field_rules` (nota sem corpo, pdf sem arquivo, pdf apontando para PNG, link com `file_id` → 422); `test_cannot_attach_other_users_file` (404); `test_file_cannot_back_two_materials` (409); `test_list_is_isolated_and_filtered` (por matéria, tipo e `q`; Bia não vê o de Ana); `test_search_wildcards_are_literal` (`q="100%"` só acha título com esse texto; `q="_"` não casa tudo); `test_delete_removes_file_row_and_bytes` (`storage.exists` falso); `test_delete_other_users_material_is_404`; `test_material_on_invisible_subject_is_404`; flashcards: create/list/search/delete e isolamento.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pytest -q`, `ruff` — fim do backend. **Step 5:** `git commit -m "api: materiais e flashcards da biblioteca pessoal"`.

---

### Task 18: Biblioteca na matéria — notas, links e flashcards

**Files:**
- Create: `src/features/aprender/MaterialsSection.tsx`, `src/api/materials.ts`
- Modify: `src/app/(tabs)/aprender/[subjectId]/index.tsx` (terceira opção **Materiais**), `src/api/types.ts`
- Test: `__tests__/materials-section.test.tsx`

**Interfaces:**
- `api/materials.ts`: `useMaterials(subjectId, {q, kind})`, `useCreateMaterial()`, `useDeleteMaterial()`, `useFlashcards(subjectId, q)`, `useCreateFlashcard()`, `useDeleteFlashcard()`.
- `MaterialsSection`: campo "Buscar na biblioteca" (debounce 300 ms); chips Tudo · Notas · Links · Arquivos · Flashcards; botões "Nova nota", "Novo link", "Novo flashcard" abrem formulários inline (título+texto; título+URL; frente+verso) com validação local (campos obrigatórios, URL começando com `http://`/`https://`); lista com tipo em texto, título e trecho; link abre com `Linking.openURL`; remover pede confirmação em dois toques ("Remover" → "Confirmar remoção"); estados vazios ("Sua biblioteca desta matéria está vazia." / "Nada encontrado para a busca."); erro da API em `ErrorText`/`ErrorState`. Botões de arquivo entram na Task 19.

- [ ] **Step 1: Testes:** lista os materiais e flashcards mockados com o tipo em texto; busca envia `q` após o debounce; chip de tipo envia `kind`; criar nota/link/flashcard chama o `POST` certo com o `subject_id` da rota; URL sem `http(s)` mostra erro local e não chama a API; remover exige o segundo toque e chama `DELETE`; vazio e "nada encontrado" mostram a mensagem correta; "Materiais" aparece no seletor.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: biblioteca da materia com notas, links e flashcards"`.

---

### Task 19: Biblioteca na matéria — PDF e imagens

**Files:**
- Create: `src/lib/upload.ts`
- Modify: `package.json`/`app.json` (via `npx expo install expo-document-picker expo-image-picker`; textos de permissão em pt-BR no plugin do `expo-image-picker`, só biblioteca de fotos, sem câmera), `src/api/client.ts`, `src/api/materials.ts` (`useUploadFile`, `useOpenFile`), `src/features/aprender/MaterialsSection.tsx`
- Test: `__tests__/client.test.ts`, `__tests__/upload.test.ts`, `__tests__/materials-section.test.tsx`

**Interfaces:**
- `api()` aceita `body` do tipo `FormData`: não define `Content-Type` (o `fetch` coloca o limite do multipart) e não faz `JSON.stringify`; o refresh de token continua funcionando.
- `lib/upload.ts`: `type PickedFile = { uri: string; name: string; mimeType?: string; file?: File }`; `toFormData(f: PickedFile): FormData` — na web usa `f.file`; no nativo anexa `{ uri, name, type }`; `pickPdf(): Promise<PickedFile | null>` e `pickImage(): Promise<PickedFile | null>` (cancelar devolve `null`); `uploadErrorMessage(status: number): string` — 413 "Arquivo maior que 10 MB.", 415 "Use PDF, PNG, JPEG ou WebP.", demais "Não foi possível enviar. Tente de novo."
- `useUploadFile()` → `POST /files`; `useOpenFile()` → `GET /files/{id}/link` e `WebBrowser.openBrowserAsync(baseUrl + path)`.
- Seção: botões "Adicionar PDF" e "Adicionar imagem": escolher → enviar → `POST /materials` (`kind` `pdf`/`image`, título = nome do arquivo sem extensão); a linha mostra "PDF"/"Imagem" e abre ao tocar.

- [ ] **Step 1: Testes:** `client` — corpo `FormData` não vira JSON nem leva `Content-Type: application/json`; `upload` — `toFormData` usa `file` na web e `{uri,name,type}` no nativo; `uploadErrorMessage` para 413, 415 e outro; seção — escolher PDF faz `POST /files` e depois `POST /materials` com o `file_id` devolvido; cancelar o seletor não chama a API; erro 413/415 mostra a mensagem certa e **não** cria material; tocar num material de arquivo chama `/files/{id}/link` e abre o navegador com a URL base + `path`.
- [ ] **Step 2:** FAIL. **Step 3:** instalar dependências, implementar. **Step 4:** `npx jest`, `tsc`. **Step 5:** `git commit -m "mobile: pdf e imagens na biblioteca da materia"`.

---

### Task 20: Documentação e verificação final

**Files:** Create `docs/decisoes/0006-aprender-metricas-e-biblioteca.md`; modify `CLAUDE.md`, `docs/decisoes/0003-storage-de-arquivos.md` (validação de upload agora implementada).

- [ ] **Step 1: Docs.** ADR 0006: definições de métricas (tentativas, progresso, 1ª tentativa, período e fuso), regras de sessão de estudo (limites e idempotência), tipos/limite de upload, link assinado de 5 min, limites conhecidos (arquivos órfãos, sessão perdida ao fechar o app, busca sem `unaccent`). Atualizar CLAUDE.md: estado da Fase 2, rotas novas de Aprender, comandos (nenhum novo), pendências. Marcar a validação de upload como feita no ADR 0003.
- [ ] **Step 2: Suítes completas.** `cd apps/api && .venv/bin/pytest -q && .venv/bin/ruff check . && .venv/bin/ruff format --check .`; `.venv/bin/alembic upgrade head && .venv/bin/alembic check`; `cd apps/mobile && npx jest && npx tsc --noEmit`.
- [ ] **Step 3: Migrations em dado real.** Confirmar que as duas migrations sobem e descem sobre o banco de dev (com o backup feito na Task 0 como rede de segurança).
- [ ] **Step 4: Teste manual no navegador** (API em porta livre com `CORS_ORIGINS` da porta do Expo; as portas 8000/8081 podem estar ocupadas por instâncias do usuário, **não encerrá-las**; subir o Expo sem `CI=1`): conta nova → onboarding → Aprender mostra só a matéria escolhida; "+" busca "matematica" (sem acento) e adiciona; **Outros**: criar matéria, assunto e questão, resolvê-la; Visão geral vazia mostra os estados vazios e, depois de responder, os gráficos; filtro Semana/Mês/Tudo; Questões: escopos, salvar, histórico; "Começar estudo" por ≥ 1 min e conferir as horas no cartão; Materiais: nota, link, flashcard, buscar, remover; enviar PDF e PNG, abrir, remover; arquivo `.txt` recusado; tema escuro nas telas novas; sair da conta.
- [ ] **Step 5:** `git add docs CLAUDE.md && git commit -m "docs: decisoes da fase 2 e CLAUDE.md atualizado"`.
- [ ] **Step 6:** Relatar ao usuário o que passou, o que não foi verificado (aparelho real) e os desvios declarados. Não fazer merge sem pedido.
