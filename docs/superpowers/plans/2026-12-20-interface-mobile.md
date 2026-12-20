# Interface mobile v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir o app Expo da v1 (login, onboarding, Hoje, sessão de questões, Praticar, Erros, Você) ligado à API existente.

**Architecture:** App React Native com Expo Router em `apps/mobile`. Um cliente HTTP único renova o token com fila; TanStack Query guarda o estado do servidor; componentes-base em `src/ui` seguem os tokens visuais e as telas só os compõem. Dois ajustes pequenos no backend entram primeiro.

**Tech Stack:** Expo (SDK atual), Expo Router, TypeScript estrito, TanStack Query, expo-secure-store, react-native-svg, @expo-google-fonts (Bricolage Grotesque, Inter), lucide-react-native, Jest + jest-expo + @testing-library/react-native. Backend: FastAPI + pytest (já existente).

**Spec:** `docs/superpowers/specs/2026-12-20-interface-mobile-design.md`

## Global Constraints

- Idioma de todos os textos da interface: pt-BR.
- Cores: fundo `#FFFFFF`; superfície `#F4F3EE`; tinta e botão primário `#111111`; azul `#BFD4FF`, amarelo `#FFE27A`, menta `#B9EBD3`, rosa `#FFC7D6`, lilás `#D9CCFF`, pêssego `#FFD9B8`; links `#2B3FBF`; certo `#1F8F5F` sobre `#C9F0DC`; errado `#C0392B` sobre `#FFD6DC`.
- Cor da disciplina: um dos 6 pastéis, escolhido por hash estável do nome.
- Forma: cartões com raio 24, botão pílula preto com altura mínima 52, alvos de toque >= 44, linha de alternativa com raio 16 e letra em círculo.
- Fontes: Bricolage Grotesque (títulos e números), Inter (texto); respeitar o tamanho de fonte do sistema.
- Certo/errado nunca só por cor: sempre ícone e a palavra "Certo" / "Errado".
- Sem botão de dica na v1: `hint_used` vai sempre `false`.
- "Ver passo a passo" só aparece se `step_solution` for diferente de `null`.
- Streak, ranking e lembretes: só interruptores desligados em "Você", sem função.
- Nunca reenviar um refresh token já usado (a API derruba todas as sessões). Só uma chamada de refresh por vez.
- Tokens em `expo-secure-store` (na web, em memória). URL da API em `EXPO_PUBLIC_API_URL`.
- Fora do escopo: batalha, ranking, simulado, app do professor, IA, bloqueio de apps, modo escuro, push, publicação nas lojas.
- Backend: comandos em `apps/api`; testes com `.venv/bin/python -m pytest -q`; lint com `.venv/bin/ruff check . && .venv/bin/ruff format .`.

## Review Focus

1. Duas requisições recebem 401 ao mesmo tempo: deve haver uma única chamada de refresh e as duas são repetidas com o token novo (Task 5).
2. O refresh falha ou o servidor está fora do ar: o app volta ao login (refresh recusado) ou mostra erro com "Tentar de novo" (rede), nunca tela em branco (Tasks 5, 8, 9, 10).
3. Duplo toque em uma alternativa: a resposta é enviada uma única vez (Task 7).
4. `exam_date` nulo no Hoje: sem contagem regressiva, o cartão pede a data (Task 8).
5. Item de revisão com `question_id` nulo: aparece como concluído e não abre sessão; `step_solution` nulo esconde o botão (Tasks 7 e 8).

## File Structure

```
apps/api/                                  (ajustes)
  src/estudos/modules/questions/router.py  + GET /questions/{question_id}
  src/estudos/modules/stats/{schemas,router}.py  + subject_id, subject_name
  tests/test_cycle.py                      + 3 testes
apps/mobile/
  app/_layout.tsx                          providers, fontes, guarda de rotas
  app/(auth)/{login,register}.tsx
  app/onboarding.tsx
  app/(tabs)/{_layout,index,praticar,erros,voce}.tsx
  app/praticar/[subjectId].tsx             assuntos da disciplina
  app/sessao.tsx                           sessão de questões
  app/erros/[id].tsx                       detalhe do erro
  src/api/{tokens,client,types,hooks}.ts
  src/ui/{tokens,subjectColor}.ts
  src/ui/{Card,Button,ChoiceRow,ProgressRing,Chip,Screen}.tsx
  src/session/queue.ts                     monta a fila a partir do Hoje
  __tests__/                               testes de Jest
```

---

### Task 1: Backend, `GET /questions/{question_id}`

**Files:**
- Modify: `apps/api/src/estudos/modules/questions/router.py`
- Test: `apps/api/tests/test_cycle.py`

**Interfaces:**
- Produces: `GET /questions/{question_id}` -> `QuestionOut` (sem gabarito nem solução); 404 se a questão não existe ou a disciplina não é visível ao usuário.

- [ ] **Step 1: Write the failing tests** em `test_cycle.py`: `test_get_question_by_id_does_not_leak_answer` (200, `id` igual, `correct_answer`/`short_solution`/`step_solution` ausentes do corpo) e `test_get_question_of_other_users_subject_is_404` (usuário `bia` não vê questão de disciplina própria da `ana`; criar a disciplina, assunto e questão direto pela `SessionLocal` com `owner_id=ana`).
- [ ] **Step 2: Run** `.venv/bin/python -m pytest -q tests/test_cycle.py -k get_question`. Expected: FAIL com 404/405.
- [ ] **Step 3: Implement** `async def get_question(question_id: UUID, user: CurrentUser, session: SessionDep)` no router, reusando o mesmo join e `visible_subjects(user)` de `get_solution`.
- [ ] **Step 4: Run** a suíte inteira e o lint. Expected: tudo passa.
- [ ] **Step 5: Commit** `git commit -m "api: GET /questions/{id}"` (com o trailer de co-autoria do projeto).

### Task 2: Backend, `subject_id` e `subject_name` em `/stats/topics`

**Files:**
- Modify: `apps/api/src/estudos/modules/stats/schemas.py`, `apps/api/src/estudos/modules/stats/router.py`
- Test: `apps/api/tests/test_cycle.py`

**Interfaces:**
- Produces: `TopicStat` ganha `subject_id: UUID` e `subject_name: str`.

- [ ] **Step 1: Write the failing test** `test_topic_stats_include_subject`: após uma tentativa, `topics[0]["subject_id"] == catalog["subject_id"]` e `topics[0]["subject_name"] == "Probabilidade"`.
- [ ] **Step 2: Run** com `-k topic_stats_include_subject`. Expected: FAIL (KeyError).
- [ ] **Step 3: Implement** o join com `Subject` em `topic_stats`, incluindo as duas colunas no `select` e no `group_by`.
- [ ] **Step 4: Run** suíte e lint. Expected: passa.
- [ ] **Step 5: Commit** `api: subject_id nas estatisticas por assunto`.

### Task 3: Projeto Expo, tokens, fontes e cor por disciplina

**Files:**
- Create: `apps/mobile/` (projeto Expo com Expo Router e TypeScript), `src/ui/tokens.ts`, `src/ui/subjectColor.ts`, configuração do Jest
- Delete: `apps/mobile/README.md` (placeholder; o README novo vem na Task 12)
- Test: `apps/mobile/__tests__/subjectColor.test.ts`

**Interfaces:**
- Produces: `tokens` com `colors`, `radius` (`card: 24`, `option: 16`), `space`, `font`; `subjectColor(name: string): { bg: string }` (uma das 6 cores pastel, determinística).

- [ ] **Step 1: Criar o projeto** com `npx create-expo-app@latest apps/mobile --template default`, rodar o script de reset do template para remover as telas de exemplo e instalar as dependências do Tech Stack. Confirmar que `npx expo start --web` abre uma tela vazia.
- [ ] **Step 2: Write the failing test** `subjectColor.test.ts`: o mesmo nome devolve a mesma cor; o resultado sempre pertence aos 6 pastéis; "Física" e "Química" são cores válidas.
- [ ] **Step 3: Run** `npx jest subjectColor`. Expected: FAIL.
- [ ] **Step 4: Implement** `tokens.ts` com os valores de Global Constraints e `subjectColor` por hash simples do nome módulo 6.
- [ ] **Step 5: Carregar as fontes** em `app/_layout.tsx` (splash até carregar) e confirmar na web.
- [ ] **Step 6: Commit** `mobile: projeto expo, tokens e cor por disciplina`.

### Task 4: Componentes-base

**Files:**
- Create: `src/ui/Card.tsx`, `Button.tsx`, `ChoiceRow.tsx`, `ProgressRing.tsx`, `Chip.tsx`, `Screen.tsx`
- Test: `__tests__/ui.test.tsx`

**Interfaces:**
- Produces:
  - `Card({ color?: string; children })`
  - `Button({ label: string; onPress: () => void; disabled?: boolean; variant?: 'primary' | 'ghost' })` (primary = pílula preta, `accessibilityRole="button"`, altura >= 52)
  - `ChoiceRow({ letter: string; text: string; state: 'idle' | 'selected' | 'right' | 'wrong'; onPress?: () => void; disabled?: boolean })` (right/wrong com ícone e `accessibilityLabel` contendo "Certo"/"Errado")
  - `ProgressRing({ value: number | null; size?: number })` (`null` = anel vazio e rótulo "—")
  - `Chip({ label: string; active?: boolean; onPress?: () => void })`
  - `Screen({ children; scroll?: boolean })` (área segura + fundo branco)

- [ ] **Step 1: Write the failing tests:** `ChoiceRow` em `right` tem o rótulo de acessibilidade com "Certo"; em `wrong`, com "Errado"; `Button` desabilitado não chama `onPress`; `ProgressRing` com `value=0.58` mostra "58%" e com `null` mostra "—".
- [ ] **Step 2: Run** `npx jest ui`. Expected: FAIL.
- [ ] **Step 3: Implement** os componentes com `react-native-svg` para o anel e os tokens da Task 3.
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: componentes-base`.

### Task 5: Cliente da API, tokens e renovação com fila

**Files:**
- Create: `src/api/tokens.ts`, `src/api/types.ts`, `src/api/client.ts`
- Test: `__tests__/client.test.ts`

**Interfaces:**
- Produces:
  - `tokens`: `get(): Promise<{access: string; refresh: string} | null>`, `set(t)`, `clear()`
  - `api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>`
  - `class ApiError extends Error { status: number; network: boolean }`
  - `onSessionExpired(cb: () => void): void` (chamado quando o refresh é recusado)
  - `types.ts` espelha os schemas da API: `Token`, `Subject`, `Topic`, `Enrollment`, `Question`, `AttemptOut`, `Solution`, `Today`, `Mistake`, `TopicStat`, `FirstTryRate`.

- [ ] **Step 1: Write the failing tests** (com `fetch` simulado): (a) 401 -> um refresh -> repete a chamada com o token novo; (b) **duas chamadas simultâneas com 401 geram exatamente um `POST /auth/refresh`** e ambas terminam com sucesso; (c) refresh recusado (401) limpa os tokens e dispara `onSessionExpired`; (d) falha de rede lança `ApiError` com `network: true` e não apaga os tokens; (e) o refresh token usado é substituído pelo novo (nunca reenviado).
- [ ] **Step 2: Run** `npx jest client`. Expected: FAIL.
- [ ] **Step 3: Implement** o cliente com uma promessa de refresh compartilhada (`let refreshing: Promise<boolean> | null`); `Authorization: Bearer` quando houver token; erros HTTP viram `ApiError`.
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: cliente da API com renovacao de token`.

### Task 6: Login, cadastro, guarda de rotas e onboarding

**Files:**
- Create: `app/(auth)/login.tsx`, `app/(auth)/register.tsx`, `app/onboarding.tsx`, `src/api/hooks.ts` (`useLogin`, `useRegister`, `useSubjects`, `useEnrollments`, `useSaveEnrollment`)
- Modify: `app/_layout.tsx` (QueryClientProvider; redireciona para login sem tokens, para onboarding sem matrícula, para as abas caso contrário; `onSessionExpired` volta ao login)
- Test: `__tests__/auth-screens.test.tsx`

**Interfaces:**
- Consumes: `api`, `tokens`, `onSessionExpired` (Task 5); `Button`, `Screen`, `Card`, `Chip` (Task 4).
- Produces: hooks de dados com os nomes acima, retornando os tipos de `types.ts`.

- [ ] **Step 1: Write the failing tests:** cadastro com senha de 7 caracteres mostra o erro "mínimo 8 caracteres" e não chama a API; 409 mostra "E-mail já cadastrado"; login com 401 mostra "E-mail ou senha incorretos"; o onboarding só habilita "Continuar" com disciplina escolhida e envia `{exam_date, daily_minutes}` (padrão 20, mínimo 5).
- [ ] **Step 2: Run** `npx jest auth-screens`. Expected: FAIL.
- [ ] **Step 3: Implement** as telas e a guarda de rotas. Data de nascimento opcional no cadastro. Disciplinas do catálogo em `Chip`s agrupados em lista rolável.
- [ ] **Step 4: Run** `npx jest` e testar à mão: cadastro -> onboarding -> abas, usando a API local (`EXPO_PUBLIC_API_URL`).
- [ ] **Step 5: Commit** `mobile: autenticacao e onboarding`.

### Task 7: Sessão de questões

**Files:**
- Create: `src/session/queue.ts`, `app/sessao.tsx`
- Modify: `src/api/hooks.ts` (`useQuestion(id)`, `useAnswer()`, `useSolution(id)`)
- Test: `__tests__/queue.test.ts`, `__tests__/sessao.test.tsx`

**Interfaces:**
- Consumes: `GET /questions/{id}` (Task 1), `POST /attempts`, `GET /questions/{id}/solution`.
- Produces: `buildQueue(today: Today): { questionId: string; topicName: string; kind: 'review' | 'new' | 'correction' }[]` na ordem revisão -> novas -> correção, sem `question_id` nulo e sem repetir a mesma questão. `app/sessao.tsx` recebe a fila como parâmetro de rota serializado.

- [ ] **Step 1: Write the failing tests:** `buildQueue` respeita a ordem, descarta revisão com `question_id: null` e remove duplicadas; na sessão, **dois toques seguidos numa alternativa enviam um único `POST /attempts`**; resposta errada mostra o cartão rosa com "Errado", a resposta correta e a solução curta; `step_solution: null` não mostra "Ver passo a passo"; com texto, mostra e abre o passo a passo; `hint_used` enviado é `false` e `seconds` é um inteiro >= 0.
- [ ] **Step 2: Run** `npx jest queue sessao`. Expected: FAIL.
- [ ] **Step 3: Implement** `buildQueue` e a tela: cabeçalho com X e progresso, enunciado, `ChoiceRow`s (letras A-E), trava as alternativas após o primeiro toque, cartão de resultado, botão "Próxima" e tela final com acertos da sessão. Erro de rede mostra "Tentar de novo" sem perder a resposta escolhida.
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: sessao de questoes`.

### Task 8: Tela Hoje

**Files:**
- Create: `app/(tabs)/_layout.tsx` (abas Hoje, Praticar, Erros, Você), `app/(tabs)/index.tsx`
- Modify: `src/api/hooks.ts` (`useToday(subjectId?)`, `useRedistribute()`)
- Test: `__tests__/hoje.test.tsx`

**Interfaces:**
- Consumes: `Today` (types), `buildQueue` (Task 7), `Card`, `Button`, `ProgressRing`.

- [ ] **Step 1: Write the failing tests:** com `days_to_exam: 5` mostra "5" e "dias para a prova"; **com `exam_date: null` não mostra contagem e mostra o pedido de data**; mostra a divisão `5 / 10 / 5` de `minutes`; "Começar" navega para a sessão com a fila; item de revisão sem `question_id` aparece como concluído; falha de rede mostra "Tentar de novo".
- [ ] **Step 2: Run** `npx jest hoje`. Expected: FAIL.
- [ ] **Step 3: Implement** o cartão azul (contagem), o amarelo (minutos e bolinhas), a lista de itens, "Redistribuir" e o seletor de disciplina quando houver mais de uma matrícula.
- [ ] **Step 4: Run** `npx jest` e testar à mão no Expo Go ou na web.
- [ ] **Step 5: Commit** `mobile: tela Hoje`.

### Task 9: Praticar

**Files:**
- Create: `app/(tabs)/praticar.tsx`, `app/praticar/[subjectId].tsx`
- Modify: `src/api/hooks.ts` (`useTopics(subjectId)`, `useTopicStats()`, `useTopicQuestions(topicId)`)
- Test: `__tests__/praticar.test.tsx`

**Interfaces:**
- Consumes: `TopicStat` com `subject_id` (Task 2), `subjectColor`, `ProgressRing`.
- Produces: `accuracyBySubject(stats: TopicStat[]): Record<string, number>` (soma de `correct` / soma de `attempts` por `subject_id`; disciplina sem tentativas não aparece).

- [ ] **Step 1: Write the failing tests:** `accuracyBySubject` agrega corretamente e ignora disciplinas sem tentativas; o cartão de disciplina sem tentativas mostra o anel vazio ("—") e não "0%"; tocar num assunto abre a sessão com as questões dele.
- [ ] **Step 2: Run** `npx jest praticar`. Expected: FAIL.
- [ ] **Step 3: Implement** a grade de cartões coloridos (`subjectColor`) e a lista de assuntos com um botão "Praticar".
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: tela Praticar`.

### Task 10: Caderno de erros

**Files:**
- Create: `app/(tabs)/erros.tsx`, `app/erros/[id].tsx`
- Modify: `src/api/hooks.ts` (`useMistakes(onlyUnconfirmed)`, `useConfirmMistake()`)
- Test: `__tests__/erros.test.tsx`

**Interfaces:**
- Consumes: `Mistake`, `GET /questions/{id}`, `GET /questions/{id}/solution` (existe tentativa, então não retorna 403).

- [ ] **Step 1: Write the failing tests:** lista vazia mostra o estado "Nenhum erro ainda"; o filtro "Não confirmados" chama a API com `only_unconfirmed=true`; "Confirmar que errei" envia a anotação e marca o erro como confirmado; o detalhe mostra enunciado, resposta correta e solução curta, e esconde "Ver passo a passo" quando é `null`.
- [ ] **Step 2: Run** `npx jest erros`. Expected: FAIL.
- [ ] **Step 3: Implement** a lista (assunto, data, selo de confirmado) e o detalhe com campo de anotação (máx. 2000 caracteres).
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: caderno de erros`.

### Task 11: Você

**Files:**
- Create: `app/(tabs)/voce.tsx`
- Modify: `src/api/hooks.ts` (`useFirstTryRate()`)
- Test: `__tests__/voce.test.tsx`

- [ ] **Step 1: Write the failing tests:** `first-try-rate` com `rate: null` mostra "Ainda sem dados"; com `rate: 0.75` mostra "75%"; os interruptores de sequência de dias e lembretes iniciam desligados e não chamam a API; "Sair" chama `POST /auth/logout`, limpa os tokens e volta ao login.
- [ ] **Step 2: Run** `npx jest voce`. Expected: FAIL.
- [ ] **Step 3: Implement** acerto por assunto (lista com `ProgressRing`), a taxa de primeira tentativa, minutos diários da matrícula, interruptores e "Sair".
- [ ] **Step 4: Run** `npx jest`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: tela Voce`.

### Task 12: Acabamento, acessibilidade e documentação

**Files:**
- Create: `apps/mobile/README.md`
- Modify: `CLAUDE.md` (estado do repositório e comandos do app), telas conforme achados

- [ ] **Step 1: Percorrer à mão** todo o fluxo (cadastro -> onboarding -> Hoje -> sessão -> erro -> caderno -> Você) com a API local e as 120 questões importadas no banco de dev (usar uma solução provisória só se o arquivo de soluções ainda não existir, e avisar o usuário).
- [ ] **Step 2: Verificar** estados de carregando, vazio e erro em todas as telas; leitor de tela com rótulos nos botões e nas alternativas; contraste do azul de links; fonte aumentada nas configurações do sistema sem cortar texto.
- [ ] **Step 3: Escrever** o README do app (instalar, `EXPO_PUBLIC_API_URL`, rodar no Expo Go e na web, rodar os testes) e atualizar o CLAUDE.md.
- [ ] **Step 4: Run** `npx jest`, `npx tsc --noEmit` e a suíte do backend. Expected: tudo passa.
- [ ] **Step 5: Commit** `mobile: acabamento e documentacao`.
