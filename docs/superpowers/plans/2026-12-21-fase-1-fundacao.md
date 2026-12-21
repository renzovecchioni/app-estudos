# Fase 1 — Fundação: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar a base da plataforma: 5 abas (Rede · Comunidades · Aprender · IA · Você) com as funções atuais reorganizadas, tema claro/escuro, componentes base, campos de perfil, regra de menor restrito, rate limiting e abstração de storage, sem perder nenhum fluxo existente.

**Architecture:** Backend: mudanças aditivas (colunas com default, tabela `files`) e três peças isoladas e testadas (`users/policy.py`, `core/ratelimit.py`, `core/storage.py`). Mobile: cores saem de `tokens` estático para um tema (`ThemeProvider` + `useThemedStyles`); as rotas ganham uma pasta por aba (`rede`, `comunidades`, `aprender`, `ia`, `voce`), movidas com `git mv` junto dos seus testes.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, pytest (apps/api); Expo SDK 58, Expo Router, TanStack Query, Jest + Testing Library (apps/mobile); lucide-react-native.

**Spec:** `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md` (seções 3–5, 10 "Fase 1"). Aprovado em 2026-12-21.

## Global Constraints

- Idioma de textos, commits e comentários: pt-BR. Commits no padrão do repositório (`api: …`, `mobile: …`, `docs: …`) e terminados com `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Migrations só aditivas e reversíveis; nenhuma tabela ou coluna existente é apagada ou tem dado sobrescrito.
- Backend em `apps/api`: Python 3.12, `uv run pytest`, `uv run ruff check .`, `uv run ruff format .`; linha ≤ 100. Scripts: `.venv/bin/python` (não `uv run python`).
- Mobile em `apps/mobile`: `npx jest`, `npx tsc --noEmit`; alias `@/` = `src/`; testes em `__tests__/`.
- Nenhum botão decorativo e nenhum dado simulado como real. Controles sem função são removidos, não escondidos atrás de estado local.
- Privacidade por padrão: `profile_visibility` começa `private`. Usuário sem data de nascimento é tratado como menor restrito.
- Contraste de texto ≥ 4,5:1 nos dois temas. Estado nunca só por cor.
- Texto sobre cartão pastel usa sempre a cor `onPastel` (escura), nos dois temas.
- Não tocar em `Renzotheus_ENEM_120_questoes_com_gabarito.txt` (arquivo do usuário, não rastreado).
- Banco de dev: cluster local `.devdb` na porta 5434 (CLAUDE.md). Subir antes dos testes do backend: `/usr/lib/postgresql/18/bin/pg_ctl -D .devdb/data -o "-p 5434 -k /tmp -c listen_addresses=127.0.0.1" -l .devdb/pg.log start`.

## Desvios do plano geral aprovado (declarados)

- `user_settings` **não** entra na Fase 1: nada a consome aqui. Entra na Fase 3, junto com lembretes e streak reais.
- `avatar_file_id` **não** entra na Fase 1: criaria FK circular `users ↔ files` sem uso. Entra com o perfil público (Fase 4).
- `S3Storage` e `core/permissions.py` **não** entram na Fase 1: não há deploy nem permissão real para exercitá-los. A interface `Storage` permite adicionar o S3 depois; o `permissions` nasce na Fase 4/5 com a primeira regra de verdade. A regra de menor restrito fica em `users/policy.py`.
- Os interruptores "Sequência de dias" e "Lembretes" da tela Você são **removidos** (só estado local, sem função). Voltam na Fase 3 com backend.

## Review Focus

1. Menor de idade na borda: nascido há exatamente 18 anos hoje (adulto), um dia antes (menor), 29/02, e sem data (menor). Teste na Task 1.
2. `PATCH /me` com username repetido só por caixa/espaços, username inválido, fuso inexistente e visibilidade pública para menor. Teste na Task 2.
3. Chave de storage com `..`, caminho absoluto ou vazia. Teste na Task 3.
4. Muitas tentativas de login: resposta 429 com `Retry-After`, e a tela mostra mensagem útil em vez de "erro genérico". Testes nas Tasks 4 e 8.
5. Texto ilegível sobre pastel no tema escuro, e anel de progresso invisível sobre fundo escuro. Testes nas Tasks 6, 7, 8 e 9.
6. Usuário sem matrícula ainda cai no onboarding depois da reestruturação das abas. Teste na Task 12.

---

## Mapa de arquivos

**Backend (criar):** `modules/users/policy.py`, `modules/files/{__init__,models}.py`, `core/ratelimit.py`, `core/storage.py`, `alembic/versions/<id>_perfil_e_arquivos.py`, `tests/{test_policy,test_profile,test_ratelimit,test_storage}.py`.
**Backend (modificar):** `modules/users/{models,schemas,router}.py`, `modules/auth/router.py`, `models.py`, `core/config.py`, `tests/conftest.py`, `.gitignore`.

**Mobile (criar):** `src/ui/{theme.tsx,Text.tsx,EmptyState.tsx,TabStack.tsx}`, `src/features/hoje/HojeSection.tsx`, `src/features/voce/DesempenhoSection.tsx`, `src/app/index.tsx`, `src/app/(tabs)/{rede,comunidades,ia}/{_layout,index}.tsx`, `src/app/(tabs)/aprender/_layout.tsx`, `src/app/(tabs)/voce/_layout.tsx`, `__tests__/{theme,placeholders,tabs-layout}.test.tsx`.
**Mobile (mover):** `(tabs)/praticar.tsx → (tabs)/aprender/index.tsx`; `praticar/[subjectId].tsx → (tabs)/aprender/[subjectId].tsx`; `(tabs)/erros.tsx → (tabs)/aprender/erros/index.tsx`; `erros/[id].tsx → (tabs)/aprender/erros/[id].tsx`; `(tabs)/index.tsx → features/hoje/HojeSection.tsx` (conteúdo); `(tabs)/voce.tsx → (tabs)/voce/index.tsx`.
**Mobile (modificar):** `src/ui/*` (tema), `src/ui/tokens.ts`, `src/app/(tabs)/_layout.tsx`, `sessao.tsx`, `onboarding.tsx`, `(auth)/*`, `__tests__/helpers/render.tsx` e os testes das telas movidas.

**Docs:** `docs/decisoes/0001…0005-*.md`, `README.md`, `CLAUDE.md`.

---

### Task 0: Branch da fase

**Files:** nenhum.

- [ ] **Step 1:** `git switch -c feat/fase-1-fundacao` (a partir de `feat/interface-mobile`). Confirmar com `git status --short` que só o `.txt` do usuário aparece não rastreado.
- [ ] **Step 2:** Subir o Postgres de dev (comando em Global Constraints) e rodar a base: `cd apps/api && uv run pytest -q` e `cd apps/mobile && npx jest && npx tsc --noEmit`. Esperado: tudo verde. Se algo já falhar, parar e relatar antes de mudar código.
- [ ] **Step 3:** Commit do spec e deste plano: `git add docs/superpowers && git commit -m "docs: plano geral e mini-plano da fase 1"`.

---

### Task 1: Regra de menor restrito

**Files:**
- Create: `apps/api/src/estudos/modules/users/policy.py`
- Test: `apps/api/tests/test_policy.py`

**Interfaces:**
- Produces: `def is_restricted_minor(birth_date: date | None, today: date | None = None) -> bool` — `True` se `birth_date` é `None` ou a idade em anos completos é < 18. `today` padrão = `date.today()`.

- [ ] **Step 1: Testes** (`test_policy.py`), com `today=date(2026, 12, 21)` fixo:
  - `test_without_birth_date_is_restricted`: `None` → `True`.
  - `test_turning_18_today_is_not_restricted`: `date(2008,12,21)` → `False`.
  - `test_one_day_before_18_is_restricted`: `date(2008,12,22)` → `True`.
  - `test_adult_is_not_restricted`: `date(1990,1,1)` → `False`.
  - `test_leap_day_birth`: nascido `date(2008,2,29)`; com `today=date(2026,2,28)` → `True`; com `today=date(2026,3,1)` → `False`.
- [ ] **Step 2:** `cd apps/api && uv run pytest tests/test_policy.py -v` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar `is_restricted_minor`** em `policy.py`: idade = `today.year - b.year - ((today.month, today.day) < (b.month, b.day))`.
- [ ] **Step 4:** mesmo comando → PASS. `uv run ruff check . && uv run ruff format .`.
- [ ] **Step 5:** `git add apps/api && git commit -m "api: regra de menor restrito"`.

---

### Task 2: Campos de perfil em `users` e `PATCH /me`

**Files:**
- Modify: `apps/api/src/estudos/modules/users/models.py`, `schemas.py`, `router.py`
- Test: `apps/api/tests/test_profile.py`

**Interfaces:**
- Consumes: `is_restricted_minor` (Task 1); fixtures `client`, `register`, `auth` de `tests/conftest.py`.
- Produces: colunas em `User`: `username: str | None` (String(30), único, sempre minúsculo), `display_name: str | None` (String(60)), `bio: str | None` (String(280)), `timezone: str` (String(64), `server_default="America/Sao_Paulo"`), `profile_visibility: str` (String(16), `server_default="private"`). `UserOut` ganha esses campos mais `is_restricted_minor: bool` (computado de `birth_date`). `UserUpdate` aceita os mesmos campos editáveis; `profile_visibility: Literal["private","followers","public"]`.

Regras do `PATCH /me` (aplicar só campos presentes em `model_fields_set`):
- `username`: `strip().lower()`, regex `^[a-z0-9_]{3,30}$` (422 se inválido), `null` limpa; já em uso por outro usuário → **409**.
- `display_name`: strip, 1–60 caracteres (vazio → 422); `null` limpa. `bio`: strip, ≤ 280; `null` limpa.
- `timezone`: precisa ser um identificador válido de `zoneinfo.ZoneInfo`, senão 422; `null` → 422.
- `profile_visibility` diferente de `private` para menor restrito → **403** ("Perfil de menor de idade permanece privado").
- Regras de `birth_date` existentes continuam.

- [ ] **Step 1: Testes** (`test_profile.py`), registrando com `birth_date` quando preciso (`"2000-01-01"` adulto, `"2015-01-01"` menor):
  - `test_new_user_defaults`: `GET /me` → `timezone == "America/Sao_Paulo"`, `profile_visibility == "private"`, `username is None`, `is_restricted_minor is True` (sem data).
  - `test_adult_is_not_restricted`: adulto → `is_restricted_minor is False`.
  - `test_patch_profile_fields_roundtrip`: adulto faz PATCH de `display_name=" Ana "`, `bio`, `username="Ana_Estuda"`; resposta tem `display_name=="Ana"`, `username=="ana_estuda"`.
  - `test_username_conflict_is_case_insensitive`: ana toma `ana_estuda`; bia tenta `ANA_ESTUDA ` → 409; ana repetir o próprio username → 200.
  - `test_invalid_username_rejected`: `"ab"`, `"com espaço"`, `"a"*31` → 422.
  - `test_invalid_timezone_rejected`: `"Marte/Phobos"` → 422; `"America/Sao_Paulo"` e `"Europe/Lisbon"` → 200.
  - `test_blank_display_name_rejected`: `"   "` → 422.
  - `test_minor_cannot_make_profile_public`: menor com `public` e `followers` → 403 nos dois; `private` → 200.
  - `test_adult_can_make_profile_public`: adulto `public` → 200.
  - `test_patch_without_fields_keeps_values`: PATCH `{}` não altera nada.
  - `test_birth_date_update_still_works` (regressão): `{"birth_date": "2001-05-05"}` → 200 e persiste.
- [ ] **Step 2:** `uv run pytest tests/test_profile.py -v` → FAIL.
- [ ] **Step 3: Implementar** modelo, schemas (validadores Pydantic para strip/regex/zoneinfo, `computed_field` para `is_restricted_minor`) e o router (`IntegrityError` do username → 409; fazer a checagem de menor com `is_restricted_minor(user.birth_date)` usando a data de nascimento **depois** de aplicar o `birth_date` do mesmo PATCH, para não bloquear indevidamente quem corrige a data).
- [ ] **Step 4:** `uv run pytest -q` (suíte inteira: nada existente quebra) → PASS. `uv run ruff check . && uv run ruff format .`.
- [ ] **Step 5:** `git add apps/api && git commit -m "api: campos de perfil e fuso em /me"`.

Limite conhecido (documentar no ADR 0005, não resolvível só com código): a data de nascimento é autodeclarada; um menor pode informar outra data. A verificação real de idade fica como pendência jurídica/produto.

---

### Task 3: Abstração de storage e tabela `files`

**Files:**
- Create: `apps/api/src/estudos/core/storage.py`, `apps/api/src/estudos/modules/files/__init__.py`, `apps/api/src/estudos/modules/files/models.py`
- Modify: `apps/api/src/estudos/core/config.py`, `apps/api/src/estudos/models.py`, `.gitignore` (adicionar `.storage/`)
- Test: `apps/api/tests/test_storage.py`

**Interfaces:**
- Produces em `core/storage.py`:
  - `class Storage(Protocol)` com `async def put(self, key: str, data: bytes) -> None`, `async def get(self, key: str) -> bytes` (levanta `FileNotFoundError`), `async def delete(self, key: str) -> None` (idempotente), `async def exists(self, key: str) -> bool`.
  - `class LocalDiskStorage(root: Path)` implementando `Storage`.
  - `def validate_key(key: str) -> str` — aceita `^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$` sem segmento `..` nem `//`; senão `ValueError`.
  - `def get_storage() -> Storage` (cache), lê `storage_local_dir` (padrão `.storage`) de `Settings`.
- Produces em `files/models.py`: `class File(IdMixin, CreatedAtMixin, Base)`, tabela `files`: `owner_id` (FK `users.id`, `ondelete="CASCADE"`, index), `storage_key` (String(255), único), `mime` (String(100)), `size_bytes` (Integer), `sha256` (String(64)).

- [ ] **Step 1: Testes** (`test_storage.py`, usando `tmp_path`):
  - `test_put_get_roundtrip`: grava `b"abc"` em `"u1/doc.pdf"`, lê igual; subpastas são criadas.
  - `test_get_missing_raises`: `FileNotFoundError`.
  - `test_delete_is_idempotent_and_exists`: `exists` verdadeiro, `delete` duas vezes sem erro, `exists` falso.
  - `test_put_overwrites`.
  - `test_invalid_keys_rejected` (parametrizado, em `put`, `get`, `delete`, `exists`): `"../x"`, `"a/../../x"`, `"/etc/passwd"`, `""`, `"a//b"`, `"a\\b"`, `"a b"`, `"x"*300` → `ValueError`; nada é criado fora de `tmp_path`.
  - `test_file_row_persists` (usa `client`/`ana` para ter usuário e `SessionLocal`): cria `File` e relê; `storage_key` duplicada → `IntegrityError`.
- [ ] **Step 2:** `uv run pytest tests/test_storage.py -v` → FAIL.
- [ ] **Step 3: Implementar** `LocalDiskStorage` (resolver `root / key` e conferir que o caminho resolvido continua dentro de `root`; I/O bloqueante via `asyncio.to_thread`), o modelo `File` (registrar em `models.py`) e a configuração.
- [ ] **Step 4:** `uv run pytest -q` → PASS; `ruff`.
- [ ] **Step 5:** `git add apps/api .gitignore && git commit -m "api: abstracao de storage e tabela files"`.

---

### Task 4: Rate limiting em login, cadastro e refresh

**Files:**
- Create: `apps/api/src/estudos/core/ratelimit.py`
- Modify: `apps/api/src/estudos/modules/auth/router.py`, `apps/api/src/estudos/core/config.py`, `apps/api/tests/conftest.py`
- Test: `apps/api/tests/test_ratelimit.py`

**Interfaces:**
- Produces em `ratelimit.py`:
  - `class SlidingWindowLimiter(limit: int, window_seconds: float, clock: Callable[[], float] = time.monotonic)` com `hit(key: str) -> float` (retorna `0.0` se permitido e registra a chamada; senão os segundos até liberar) e `reset() -> None`. Descarta chaves sem chamadas recentes.
  - `def rate_limit(name: str, limit: int, window_seconds: float)` — devolve uma dependência FastAPI que usa a chave `f"{name}:{request.client.host}"`, levanta `HTTPException(429, "Muitas tentativas. Aguarde e tente de novo.", headers={"Retry-After": str(ceil(wait))})`, e registra o limiter para `reset_all()`. Não faz nada se `Settings.rate_limit_enabled` for falso.
  - `def reset_all() -> None`.
- `Settings.rate_limit_enabled: bool = True`.
- Limites: `POST /auth/login` 10/60 s, `POST /auth/register` 10/60 s, `POST /auth/refresh` 30/60 s.
- `conftest.py`: fixture autouse que chama `reset_all()` antes de cada teste.

- [ ] **Step 1: Testes** (`test_ratelimit.py`):
  - Unitários com relógio falso: `test_allows_up_to_limit_then_blocks` (3 permitidas, 4ª devolve > 0); `test_window_slides` (avançar o relógio além da janela libera); `test_keys_are_independent`; `test_retry_after_is_time_until_oldest_expires` (valor exato com relógio falso); `test_reset_clears`.
  - Endpoint: `test_login_is_throttled_after_10_attempts` (11ª tentativa com senha errada → 429, header `Retry-After` presente e inteiro ≥ 1; as 10 primeiras → 401); `test_register_is_throttled`; `test_throttle_does_not_leak_between_tests` (um teste esgota o limite e o seguinte, com `reset_all` automático, volta a logar com sucesso); `test_other_routes_not_throttled` (20 × `GET /health` → 200).
- [ ] **Step 2:** `uv run pytest tests/test_ratelimit.py -v` → FAIL.
- [ ] **Step 3: Implementar** limiter, dependência e aplicação via `dependencies=[Depends(rate_limit(...))]` nos três endpoints.
- [ ] **Step 4:** `uv run pytest -q` (os testes antigos de auth continuam verdes com o reset automático) → PASS; `ruff`.
- [ ] **Step 5:** `git add apps/api && git commit -m "api: rate limiting em login, cadastro e refresh"`.

Limite conhecido (ADR 0001): contagem em memória por processo e por IP direto do socket; atrás de proxy reverso todos parecem o mesmo IP, e com mais de uma instância o limite multiplica. Resolver ao definir o deploy.

---

### Task 5: Migration de perfil e arquivos

**Files:**
- Create: `apps/api/alembic/versions/<id>_perfil_e_arquivos.py`

- [ ] **Step 1:** `cd apps/api && uv run alembic revision --autogenerate -m "perfil e arquivos"`. Revisar o arquivo gerado: deve criar `files` (com índice em `owner_id` e unique em `storage_key`) e adicionar a `users`: `username` (+ unique), `display_name`, `bio`, `timezone` (`server_default='America/Sao_Paulo'`, NOT NULL), `profile_visibility` (`server_default='private'`, NOT NULL). Nenhum `drop_*`. O `downgrade` remove só o que o `upgrade` criou.
- [ ] **Step 2: Migrar com dados existentes.** No banco `estudos` de dev: garantir que há ao menos 1 usuário (via `psql -p 5434 -h 127.0.0.1 estudos`) antes de `uv run alembic upgrade head`; depois conferir que o usuário continua com `timezone = 'America/Sao_Paulo'` e `profile_visibility = 'private'`.
- [ ] **Step 3:** `uv run alembic downgrade -1` → sem erro, usuário preservado; `uv run alembic upgrade head` de novo.
- [ ] **Step 4:** `uv run alembic check` → "No new upgrade operations detected." (modelos e migration alinhados).
- [ ] **Step 5:** `git add apps/api/alembic && git commit -m "api: migration de perfil e arquivos"`.

---

### Task 6: Tema claro/escuro (`theme.tsx`)

**Files:**
- Create: `apps/mobile/src/ui/theme.tsx`
- Modify: `apps/mobile/__tests__/helpers/render.tsx`
- Test: `apps/mobile/__tests__/theme.test.tsx`

**Interfaces:**
- Produces:
  - `export type Colors = { background: string; surface: string; ink: string; inverse: string; muted: string; border: string; link: string; onPastel: string; tabInactive: string; pastel: { blue; yellow; mint; pink; lilac; peach: string }; right: { fg; bg: string }; wrong: { fg; bg: string } }`.
  - `export const lightColors: Colors`, `export const darkColors: Colors`.
  - `export function ThemeProvider(props: { children: ReactNode; scheme?: "light" | "dark" })` — sem `scheme`, segue `useColorScheme()` (nulo = claro).
  - `export function useTheme(): { colors: Colors; scheme: "light" | "dark" }` — fora de um provider devolve o tema claro (não quebra telas/testes antigos).
  - `export function useThemedStyles<T>(factory: (c: Colors) => T): T` — memoizado por `scheme`.
- Valores iniciais. Claro: `background #FFFFFF`, `surface #F4F3EE`, `ink #111111`, `inverse #FFFFFF`, `muted #55554F`, `border #D9D8D0`, `link #2B3FBF`, `onPastel #111111`, `tabInactive #8A8A84`; pastéis, `right`, `wrong` como em `tokens.ts` hoje. Escuro: `background #121212`, `surface #1E1E1C`, `ink #F4F3EE`, `inverse #111111`, `muted #B5B5AE`, `border #3A3A36`, `link #9DB0FF`, `onPastel #111111`, `tabInactive #8A8A84`; pastéis, `right`, `wrong` iguais aos claros.
- `renderScreen(ui, opts?: { scheme?: "light" | "dark" })` em `helpers/render.tsx` passa a envolver com `ThemeProvider`.
- Consumida por: Tasks 7–12. `tokens.colors` continua existindo até a Task 12 (migração gradual).

- [ ] **Step 1: Testes** (`theme.test.tsx`):
  - `test_useTheme_defaults_to_light_without_provider`: `colors.ink === "#111111"`.
  - `test_provider_scheme_dark`: com `scheme="dark"`, `colors.background === "#121212"` e `scheme === "dark"`.
  - `test_provider_follows_system_scheme`: mockar `react-native` `useColorScheme` → `"dark"` e `null`.
  - `test_useThemedStyles_recomputes_on_scheme_change`.
  - **Contraste** (função `contrast(a, b)` WCAG no próprio teste), para `light` e `dark`, ≥ 4,5: `ink/background`, `ink/surface`, `muted/background`, `muted/surface`, `link/background`, `inverse/ink`, `onPastel` sobre cada um dos 6 pastéis, `right.fg/right.bg`, `wrong.fg/wrong.bg`.
- [ ] **Step 2:** `cd apps/mobile && npx jest __tests__/theme.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** `theme.tsx`. Se o contraste de `right`/`wrong` falhar (o par claro atual dá ~3,3:1), escurecer só o `fg` (ex.: `right.fg #14663F`, `wrong.fg #9E2A1F`) até passar, mantendo o `bg` pastel; o teste é a autoridade.
- [ ] **Step 4:** `npx jest __tests__/theme.test.tsx` → PASS; `npx tsc --noEmit` → sem erros.
- [ ] **Step 5:** `git add apps/mobile && git commit -m "mobile: tema claro e escuro"`.

---

### Task 7: Componentes base theme-aware, `Text` e `EmptyState`

**Files:**
- Create: `apps/mobile/src/ui/Text.tsx`, `apps/mobile/src/ui/EmptyState.tsx`
- Modify: `src/ui/{Button,Chip,Card,Screen,Field,ChoiceRow,ProgressRing,ErrorState,subjectColor}.ts(x)` (usar `useThemedStyles`/`useTheme` no lugar de `tokens.colors`)
- Test: `__tests__/ui.test.tsx` (existente, estender)

**Interfaces:**
- Consumes: `useTheme`, `useThemedStyles` (Task 6).
- Produces:
  - `Text({ variant?: "title" | "heading" | "body" | "label" | "caption"; tone?: "ink" | "muted" | "onPastel"; ...TextProps })`. Padrões: `body`/`ink`. Tamanhos/fontes: `title` 32 `tokens.font.title`; `heading` 20 `tokens.font.title`; `body` 16 `tokens.font.body`; `label` 14 `tokens.font.bodyMedium`; `caption` 13 `tokens.font.body` com tom `muted` por padrão.
  - `EmptyState({ title: string; message: string; icon?: LucideIcon })` — bloco centralizado, `accessibilityRole="summary"`, **sem ações**.
  - `ProgressRing` ganha `tone?: "onPastel" | "onBackground"` (padrão `onPastel`); `onBackground` usa `ink` no traço/rótulo e `border` na trilha.
  - `Card` com cor padrão `colors.surface`; `Button` primário usa `ink` de fundo e `inverse` no rótulo; `Chip` ativo idem.
  - `subjectColor(name)` continua devolvendo `{ bg }` dos pastéis (iguais nos dois temas).

- [ ] **Step 1: Testes** (acrescentar a `ui.test.tsx`, usando `render` dentro de `ThemeProvider scheme="dark"` quando preciso):
  - `test_text_variants_and_tones`: `caption` tem a cor `muted`; `tone="onPastel"` em tema escuro tem cor `#111111`; `title` tem `fontSize: 32`.
  - `test_button_primary_label_uses_inverse_in_dark`: rótulo `#111111` sobre fundo `#F4F3EE`.
  - `test_ring_on_background_visible_in_dark`: com `tone="onBackground"` e tema escuro, o rótulo `58%` não tem a cor `#111111` (não some no fundo escuro).
  - `test_empty_state_renders_title_message_and_no_buttons`: `queryAllByRole("button")` vazio.
  - Os testes antigos (alternativas Certo/Errado, Button, ProgressRing) continuam passando sem alteração.
- [ ] **Step 2:** `npx jest __tests__/ui.test.tsx` → FAIL nos novos.
- [ ] **Step 3: Implementar** `Text`, `EmptyState` e migrar os componentes existentes, mantendo layout e acessibilidade (`accessibilityLabel`/`State` iguais).
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS (as telas ainda usam `tokens.colors`, que continua existindo).
- [ ] **Step 5:** `git add apps/mobile && git commit -m "mobile: componentes base com tema, Text e EmptyState"`.

---

### Task 8: Telas de entrada com tema, e mensagem de limite de tentativas

**Files:**
- Modify: `apps/mobile/src/app/(auth)/login.tsx`, `register.tsx`, `onboarding.tsx`, `sessao.tsx`, `src/app/_layout.tsx` (envolver com `ThemeProvider`; `StatusBar` conforme o tema)
- Test: `__tests__/auth-screens.test.tsx`, `__tests__/sessao.test.tsx` (existentes, estender)

**Interfaces:** Consumes `ThemeProvider`, `useThemedStyles`, `Text` (Tasks 6–7).

- [ ] **Step 1: Testes**:
  - `auth-screens`: `test_login_429_shows_rate_limit_message` — `api` rejeita com `new ApiError(429, "x")` → aparece "Muitas tentativas. Aguarde um pouco e tente de novo."; idem no cadastro (`test_register_429_...`).
  - `sessao`: `test_result_card_text_is_readable_in_dark` — com `scheme="dark"` e resposta enviada, o texto "Resposta certa: …" dentro do cartão de resultado tem cor `#111111` (`onPastel`).
- [ ] **Step 2:** `npx jest __tests__/auth-screens.test.tsx __tests__/sessao.test.tsx` → FAIL nos novos.
- [ ] **Step 3: Implementar**: trocar `tokens.colors.*` por `useThemedStyles`; no resultado da sessão o texto do cartão usa `onPastel`; no login/cadastro tratar `e.status === 429`; `_layout.tsx` raiz envolve tudo em `ThemeProvider`.
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS.
- [ ] **Step 5:** `git add apps/mobile && git commit -m "mobile: tema nas telas de entrada e na sessao; aviso de limite de tentativas"`.

---

### Task 9: Aba Aprender (Praticar + Erros)

**Files:**
- Create: `src/ui/TabStack.tsx` (`export function TabStack()` → `<Stack screenOptions={{ headerShown: false }} />`), `src/app/(tabs)/aprender/_layout.tsx` (`export { TabStack as default } from "@/ui/TabStack";`)
- Move (com `git mv`): `(tabs)/praticar.tsx → (tabs)/aprender/index.tsx`; `praticar/[subjectId].tsx → (tabs)/aprender/[subjectId].tsx`; `(tabs)/erros.tsx → (tabs)/aprender/erros/index.tsx`; `erros/[id].tsx → (tabs)/aprender/erros/[id].tsx`
- Modify: `(tabs)/_layout.tsx` (trocar as abas `praticar` e `erros` por uma só `aprender`), as quatro telas movidas (tema + `Text`), `__tests__/praticar.test.tsx` e `__tests__/erros.test.tsx` (imports e rotas)

**Interfaces:**
- Rotas: `/aprender` (grade de matérias, igual ao Praticar, com um botão "Caderno de erros" no topo), `/aprender/[subjectId]` (assuntos), `/aprender/erros` (lista), `/aprender/erros/[id]` (detalhe). `sessao` continua em `/sessao`.
- Navegação: matéria → `router.push({ pathname: "/aprender/[subjectId]", params: { subjectId } })`; "Caderno de erros" → `router.push("/aprender/erros")`; erro → `router.push({ pathname: "/aprender/erros/[id]", params: { id } })`.
- Texto sobre pastel (nome da matéria, linhas de erro) usa `onPastel`; anel do Praticar em cartão pastel mantém `tone="onPastel"`.

- [ ] **Step 1: Testes** (adaptar os existentes e acrescentar):
  - `praticar.test`: mesmos casos, apontando para os novos módulos; asserções de `router.push` com os novos `pathname`.
  - `test_aprender_has_errors_entry`: botão "Caderno de erros" chama `router.push("/aprender/erros")`.
  - `erros.test`: mesmos casos com o novo caminho (`/aprender/erros/[id]`).
  - `test_subject_name_readable_on_pastel_in_dark`: com `scheme="dark"`, o nome da matéria tem cor `#111111`.
- [ ] **Step 2:** `git mv` dos quatro arquivos; ajustar imports dos testes; `npx jest __tests__/praticar.test.tsx __tests__/erros.test.tsx` → FAIL só nos testes novos (os adaptados devem passar após a Step 3).
- [ ] **Step 3: Implementar**: layout de pilha da aba, botão "Caderno de erros", trocas de rota, tema; no `(tabs)/_layout.tsx` declarar `aprender` com ícone `BookOpen` e título "Aprender" no lugar de `praticar`/`erros`. (`index` e `voce` ainda são as telas antigas nesta task, e o app continua funcionando.)
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS. Se o `tsc` reclamar de rotas tipadas desatualizadas, iniciar o Metro uma vez (`npx expo start --web`, esperar subir, parar) para regenerar `.expo/types/router.d.ts` (ignorado pelo git) e repetir.
- [ ] **Step 5:** `git add -A apps/mobile && git commit -m "mobile: aba Aprender reune Praticar e Erros"`.

---

### Task 10: Aba Você (Hoje + desempenho) e rota inicial

**Files:**
- Create: `src/features/hoje/HojeSection.tsx`, `src/features/voce/DesempenhoSection.tsx`, `src/app/(tabs)/voce/_layout.tsx` (reuso de `TabStack`), `src/app/index.tsx`
- Move: `(tabs)/voce.tsx → (tabs)/voce/index.tsx`; conteúdo de `(tabs)/index.tsx → features/hoje/HojeSection.tsx` (apagar `(tabs)/index.tsx`)
- Modify: `(tabs)/_layout.tsx` (abas: `aprender`, `voce`), `__tests__/hoje.test.tsx`, `__tests__/voce.test.tsx`

**Interfaces:**
- `HojeSection()` — corpo da tela Hoje atual **sem** `Screen`/título "Hoje" externo; mantém estados de carregando/erro inline, `Redistribuir`, seletor de disciplinas, "Começar" (`/sessao`) e "Adicionar/Atualizar data da prova" (`/onboarding`). Exporta `HojeSection`.
- `DesempenhoSection()` — cartão "Acerto na primeira tentativa", lista "Por assunto" (anéis `tone="onBackground"`) e "Minutos por dia". Sem os interruptores.
- `(tabs)/voce/index.tsx`: `<Screen scroll>` com `Text title "Você"`, `Text heading "Hoje"`, `HojeSection`, `DesempenhoSection` e o botão "Sair".
- `src/app/index.tsx`: `export default function Index() { return <Redirect href="/voce" />; }` (mantém `router.replace("/")` do login, cadastro e onboarding funcionando).
- Texto de cartões pastel azul/amarelo do Hoje usa `onPastel`.

- [ ] **Step 1: Testes**:
  - `hoje.test`: renderizar `HojeSection` dentro de `<Screen scroll>`; **todas as asserções atuais permanecem** (dias para a prova, redistribuir, começar, prova passada, sem data, vários cursos).
  - `voce.test`: renderizar `VoceScreen` (novo caminho) com as rotas de `today`, `subjects`, `enrollments`, `stats/*` mockadas. Manter: sem dados, taxa em %, lista por assunto e minutos, Sair chama `/auth/logout` e limpa tokens. **Remover** o teste dos interruptores e **acrescentar** `test_no_decorative_toggles`: `queryByLabelText("Sequência de dias")` e `queryByLabelText("Lembretes")` são nulos. Acrescentar `test_voce_shows_today_and_performance_together`: aparecem "Hoje" e "Acerto na primeira tentativa" na mesma tela.
  - `test_index_redirects_to_voce`: renderizar `src/app/index.tsx` com `Redirect` mockado → `href === "/voce"`.
- [ ] **Step 2:** `npx jest __tests__/hoje.test.tsx __tests__/voce.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** extração das seções (sem alterar comportamento), tela Você, redirecionamento, ajuste do `_layout` e tema; apagar `(tabs)/index.tsx`.
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS.
- [ ] **Step 5:** `git add -A apps/mobile && git commit -m "mobile: aba Voce reune Hoje e desempenho"`.

---

### Task 11: Abas Rede, Comunidades e IA (em construção) e barra de 5 abas

**Files:**
- Create: `src/app/(tabs)/{rede,comunidades,ia}/_layout.tsx` (reuso de `TabStack`), `src/app/(tabs)/{rede,comunidades,ia}/index.tsx`
- Modify: `src/app/(tabs)/_layout.tsx`
- Test: `__tests__/placeholders.test.tsx`

**Interfaces:**
- Cada placeholder: `<Screen>` com `Text title` ("Rede" / "Comunidades" / "IA") e `EmptyState` com ícone e mensagem honesta, **sem botões**. Textos: Rede — "Em construção" / "Aqui vai ficar o feed de estudos, com publicações de colegas e comunidades."; Comunidades — "Em construção" / "Aqui vão ficar suas comunidades e canais de conversa."; IA — "Em construção" / "Aqui vão ficar o tutor, a criação de materiais e a gravação de aulas." Ícones: `Newspaper`, `Users`, `Sparkles`.
- `(tabs)/_layout.tsx`: ordem fixa `rede`, `comunidades`, `aprender`, `ia`, `voce`; títulos "Rede", "Comunidades", "Aprender", "IA", "Você"; ícones lucide `Newspaper`, `Users`, `BookOpen`, `Sparkles`, `User` (tamanho 24); `tabBarActiveTintColor = colors.ink`, `tabBarInactiveTintColor = colors.tabInactive`, `tabBarStyle.backgroundColor = colors.background`; `initialRouteName="voce"` (a aba de entrada enquanto Rede é placeholder — **[Minha escolha]**, voltar para `rede` quando ela tiver conteúdo). Mantém o guard: sem matrícula → `<Redirect href="/onboarding" />`; erro → `ErrorState`.

- [ ] **Step 1: Testes** (`placeholders.test.tsx`): para cada placeholder — título presente, texto "Em construção" presente, `queryAllByRole("button")` vazio.
- [ ] **Step 2:** `npx jest __tests__/placeholders.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** os três placeholders e a barra final.
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS.
- [ ] **Step 5:** `git add -A apps/mobile && git commit -m "mobile: cinco abas, com Rede, Comunidades e IA em construcao"`.

---

### Task 12: Guard de matrícula e limpeza de `tokens.colors`

**Files:**
- Modify: `src/ui/tokens.ts` (remover `colors`; ficam `radius`, `space`, `touch`, `font`), qualquer arquivo que ainda importe `tokens.colors`
- Test: `__tests__/tabs-layout.test.tsx`

**Interfaces:** Consumes `(tabs)/_layout.tsx` (Task 11).

- [ ] **Step 1: Testes** (`tabs-layout.test.tsx`, com `expo-router` mockado: `Tabs` renderiza `children`, `Tabs.Screen` registra `name`/`options.title`, `Redirect` registra `href`):
  - `test_without_enrollment_redirects_to_onboarding`: `/enrollments` → `[]` → `Redirect` com `href === "/onboarding"`.
  - `test_with_enrollment_registers_five_tabs_in_order`: títulos na ordem `["Rede","Comunidades","Aprender","IA","Você"]`.
  - `test_enrollments_error_shows_retry`: `/enrollments` rejeita → aparece "Tentar de novo".
- [ ] **Step 2:** `npx jest __tests__/tabs-layout.test.tsx` → deve PASSAR se a Task 11 está correta (é teste de proteção); se falhar, corrigir o layout, não o teste.
- [ ] **Step 3:** remover `colors` de `tokens.ts` e corrigir o que o `tsc` apontar (deve restar zero uso: `grep -rn "tokens.colors" src` vazio).
- [ ] **Step 4:** `npx jest && npx tsc --noEmit` → PASS.
- [ ] **Step 5:** `git add -A apps/mobile && git commit -m "mobile: testa guard de matricula e remove cores estaticas"`.

---

### Task 13: Documentação e decisões

**Files:**
- Create: `docs/decisoes/0001-monolito-modular.md`, `0002-tempo-real-postgres.md`, `0003-storage-de-arquivos.md`, `0004-camada-de-ia-e-custos.md`, `0005-menores-de-idade.md`
- Modify: `README.md` (trocar a menção a Supabase por "Postgres próprio", alinhando ao CLAUDE.md), `CLAUDE.md`

**Conteúdo:** cada ADR tem Contexto, Decisão, Consequências (curtas, em pt-BR), tirando do spec: 0001 monólito modular, permissões no `service`, rate limit em memória e seus limites; 0002 WebSocket + LISTEN/NOTIFY (só ids, 8 kB) e quando migrar para Redis; 0003 interface `Storage`, `LocalDiskStorage` em dev, S3 compatível em produção (pendente), cópia do arquivo ao salvar material; 0004 provedores trocáveis, camadas de custo, quotas antes de cada chamada, Anthropic + faster-whisper, nada de dado pessoal indiscriminado; 0005 perfil restrito para menores (<18 ou sem data), regras exatas, limite da data autodeclarada, consentimento parental como pendência jurídica.
`CLAUDE.md`: atualizar "Estado atual" (Fase 1 concluída; plano em `docs/superpowers/specs/2026-12-21-plataforma-estudos-design.md`), "Stack e estrutura" (5 abas, novos módulos/arquivos desta fase, tema, `users/policy.py`, `core/ratelimit.py`, `core/storage.py`), comandos novos (`alembic check`, `.storage/`), e mover da lista de decisões em aberto: #3 (menores) → decidida parcialmente (perfil restrito; consentimento pendente). Remover a frase que diz que sequência de dias e lembretes são só interface (agora removidos). Não duplicar o que o código já diz.

- [ ] **Step 1:** Escrever os 5 ADRs e as edições; conferir links relativos e que nenhum caminho citado é inventado (`ls` em cada um).
- [ ] **Step 2:** `git add docs README.md CLAUDE.md && git commit -m "docs: decisoes da fundacao e CLAUDE.md atualizado"`.

---

### Task 14: Verificação final da fase

**Files:** nenhum (só verificação; correções entram em commits próprios).

- [ ] **Step 1:** `cd apps/api && uv run pytest -q && uv run ruff check . && uv run ruff format --check .` → tudo verde.
- [ ] **Step 2:** `cd apps/mobile && npx jest && npx tsc --noEmit` → tudo verde.
- [ ] **Step 3:** Migração: `uv run alembic upgrade head && uv run alembic check` no banco `estudos`.
- [ ] **Step 4: Teste no app.** Subir a API (`.venv/bin/uvicorn estudos.main:app --reload`) e o Expo web (`npx expo start --web`). No navegador (Playwright), criar conta nova, passar pelo onboarding e conferir: 5 abas na ordem e com ícones; Rede/Comunidades/IA em construção e sem botões; Aprender → matéria → assuntos → sessão de questões → resposta certa e errada; Aprender → Caderno de erros → detalhe → confirmar; Você mostra Hoje, desempenho e Sair, sem interruptores; tema escuro (emulando `prefers-color-scheme: dark`) com texto legível em cartões pastel e anéis visíveis; login errado 11 vezes mostra a mensagem de limite. Registrar capturas de tela.
- [ ] **Step 5:** Relatar ao usuário o que passou, o que não pôde ser verificado (aparelho real) e os desvios declarados. Não mesclar na `master` sem pedido.

---

## Self-review

**Cobertura da Fase 1 (spec seção 10):** perfil/fuso → T2/T5; `files` e storage → T3/T5; rate limiting → T4; regra de menor → T1/T2; ThemeProvider claro/escuro, tipografia e componentes base → T6/T7; cinco abas com ícones → T11; telas em construção → T11; migração das 4 telas → T9/T10; ADRs, README, CLAUDE.md → T13; "todos os testes antigos passam adaptados" → T9, T10, T12, T14. Itens do spec deliberadamente fora (declarados no topo): `user_settings`, `avatar_file_id`, `S3Storage`, `core/permissions.py`.
**Consistência de tipos:** `is_restricted_minor(birth_date, today)` (T1) usada em T2; `Colors`/`useTheme`/`useThemedStyles` (T6) usadas em T7–T12; `TabStack` (T9) reutilizada em T10/T11; `Text`/`EmptyState` (T7) em T8–T11; rotas `/aprender/...` e `/voce` consistentes entre T9, T10 e T11.
**Proporção:** corpo dos passos só tem assinaturas, regras e asserções; nenhum corpo de função escrito.
