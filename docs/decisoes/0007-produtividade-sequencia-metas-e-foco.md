# 0007 — Produtividade: sequência de dias, metas, provas e modo foco

**Status:** aceita (2026-12-21)

## Contexto
A Fase 3 liga a tela Você a dados reais: perfil, várias provas, meta diária, sequência de dias, estatísticas de todas as matérias, lembrete e o modo foco. Antes, sequência e lembretes eram só interface. Cada número precisa de uma definição única e some (nunca inventa valor) quando não há dado.

## Decisão

### Dia local e atividade (`modules/activity`)
- **Dia local:** a data no fuso do usuário (`users.timezone`) **no momento da escrita**. `activity_days` tem uma linha por `(user_id, local_date)` com `studied_seconds` e `questions_answered`, gravada junto com a sessão ou a tentativa e **nunca recalculada**: mudar de fuso depois não altera dias passados.
- **Tempo de estudo** conta no dia em que a sessão **começou** (`started_at`); uma sessão que atravessa a meia-noite não se divide. **Questão** conta no dia local da tentativa.
- A atividade é **sempre registrada**, mesmo com a sequência desligada na tela. Reenviar uma sessão (mesmo `client_id`) não soma duas vezes.
- Migration: `activity_days` é preenchida a partir de `attempts` e `study_sessions` existentes, agrupando por `timezone(users.timezone, momento)`.

### Dia ativo e sequência (`activity/streaks.py`, funções puras)
- **Dia ativo:** `studied_seconds ≥ 300` (5 min de estudo) **ou** `questions_answered ≥ 5`. Abrir o app não conta.
- **Sequência atual:** dias ativos consecutivos terminando hoje; se hoje ainda não é ativo mas **ontem foi**, a sequência segue viva até o fim de hoje. **Maior sequência:** a maior corrida de dias consecutivos já registrada.
- **Opt-in na tela:** `user_settings.streak_enabled` (padrão `false`) só controla a exibição do cartão e do calendário; `GET /activity/streak` e `/activity/calendar` respondem sempre.

### Meta diária
- `user_settings.daily_goal_minutes` (padrão 20, de 5 a 600) é **global** e independe de `enrollments.daily_minutes` (minutos do plano Hoje por matéria).
- **Cumprimento (`GET /learn/overview`):** dias do período com `studied_seconds ≥ meta × 60` ÷ dias do período. `rate` é `null` quando não há nenhuma linha em `activity_days` no período. No período "tudo", os dias contam do primeiro dia com atividade até hoje.

### Provas
- `exams` (várias por usuário, até 50, data entre 2000-01-01 e hoje + 5 anos) é a **fonte única**. "Dias para a prova" usa a próxima prova com data ≥ hoje local **da matéria exibida no Hoje**; sem matéria escolhida, o Hoje abre na matéria com a prova mais próxima. `enrollments.exam_date` continua na tabela e **não é mais lida nem escrita** (nenhum dado foi apagado; a migration copiou as datas existentes para `exams`).

### Estatísticas consolidadas (`GET /learn/overview?period=`)
- Só matérias **matriculadas**. Tentativas, acerto e horas por matéria são do período; horas totais e últimos 7 dias ignoram o filtro. Acerto é certas ÷ tentativas (mesma definição do ADR 0006).
- **Matérias com maior dificuldade** (no app): até 3, por acerto crescente, só com **5 tentativas ou mais** no período.

### Modo foco
- **Livre:** cronômetro progressivo. **Pomodoro:** 25 min de foco + 5 de pausa, em ciclos; **só o foco conta** como estudo (a pausa fica fora de `studied_seconds`). **Personalizado:** de 5 a 240 min, regressivo; ao zerar o relógio congela e a tela mostra "Concluído".
- `POST /study-sessions` ganhou `method`, `goal` (até 140), `planned_seconds` (só no personalizado) e `interruptions` (0 a 1000). Continuam valendo o mínimo de 60 s no app e o teto de 12 h.
- **Interrupção:** o app sair de `active` (para segundo plano ou `inactive`) com o relógio correndo **e** em fase de foco. Pausa do usuário e pausa do Pomodoro não contam.
- Durante a sessão: tela ligada (`expo-keep-awake`) só com o relógio correndo, notificações do próprio app silenciadas (`lib/reminders.setFocusActive`) e vibração (`Vibration` do React Native) na troca foco↔pausa e ao concluir. **O app não bloqueia outros aplicativos**; a tela de configuração e a do cronômetro dizem isso. O que falta para o bloqueio real está em `docs/modo-foco-nativo.md`.

### Sessão que sobrevive ao fechamento e fila de pendentes (`lib/activeSession.ts`, `lib/pendingSessions.ts`)
- O cronômetro grava um **snapshot** (`AsyncStorage`) a cada mudança de estado e a cada 15 s com o relógio correndo, e ao sair da tela. A aba Aprender mostra "Sessão em andamento" com **Retomar** e **Descartar**. A sessão volta **pausada**, no último instante gravado: o tempo com o app fechado não conta.
- Falha ao salvar que não seja recusa definitiva (rede, 5xx, 429) oferece **Salvar depois**: a sessão fechada entra numa fila local e segue para o servidor ao abrir o app e ao voltar ao primeiro plano (idempotente por `client_id`). O envio faz **uma passada por chamada**, na ordem; sai da fila o item aceito ou recusado de vez (4xx, exceto 401/408/429); a passada para na primeira falha que pode passar.
- **Uma sessão aberta por vez:** a tela de foco (e o botão Iniciar do cronômetro) recusam começar outra enquanto houver um snapshot; oferecem Retomar ou Descartar. Uma tela de cronômetro que perceba o snapshot apagado ou trocado por outra sessão para de regravá-lo. Se a mesma sessão for aberta em duas telas, o `client_id` igual impede o servidor de contar em dobro (vale a primeira a salvar).
- **Snapshot, fila e lembrete são da conta que os criou:** login, cadastro, logout e sessão expirada apagam o snapshot e a fila e **cancelam o lembrete diário agendado**. Se o cronômetro ainda estiver montado ao sair da conta, ele pode regravar o snapshot até o próximo login, que o apaga de novo (nada é enviado a outra conta).

### Lembrete
- Um lembrete **diário** local (`expo-notifications`) no horário escolhido, com a meta no texto. Dias da semana não existem. Na web a tela explica que o lembrete só funciona no celular.

## Consequências / limites conhecidos
- **Lembrete, vibração, tela ligada e `AppState` não foram verificados em aparelho real**; só a lógica pura e o comportamento na web têm teste. Notificações no Expo Go têm restrições conhecidas.
- Sem módulo nativo: nada de "Não perturbe", fixar tela ou bloqueio de apps (ver `docs/modo-foco-nativo.md`).
- Se o aparelho desligar ou o sistema matar o app entre dois snapshots, até **15 s** de estudo se perdem.
- Na web os tokens ficam só em memória: recarregar a página desloga, e o login apaga o snapshot, então não há retomada após recarregar.
- A fila é apagada ao trocar de conta: sessões ainda não enviadas da conta anterior se perdem (preferível a enviá-las para outra conta). Vale também para a sessão expirada da mesma conta: guardar um dono por item é trabalho da Fase 4. Resta uma janela de microtarefas entre a checagem de conta e a leitura do token no envio.
- Mudar o fuso refaz Hoje, atividade e estatísticas, mas não regrava dias passados.
- **Migration:** o `downgrade` apaga `exams`, `user_settings` e `activity_days`; como `enrollments.exam_date` deixou de ser atualizada, descer e subir de novo recria como "Prova" as provas que o usuário já havia apagado. É aceitável para reverter em desenvolvimento, não em produção.
- O fuso vem de `users.timezone`; mudá-lo vale só para as escritas seguintes (dias antigos ficam como foram gravados).
- Perfil: foto e seguidores passaram a existir na Fase 4 (ADR 0008); comunidades, na Fase 5 (ADR 0009), sem aparecer no perfil.
