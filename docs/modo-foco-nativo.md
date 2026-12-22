# Modo foco: o que o app faz hoje e o que exige código nativo

## O que existe (todas as plataformas)
Cronômetro (livre, Pomodoro, personalizado), tela ligada enquanto o relógio corre, notificações **do próprio app** silenciadas, contagem de vezes em que o aluno saiu do app e vibração na troca de fase. **Nada disso impede o aluno de abrir outro aplicativo**, e a interface diz isso. Nenhum bloqueio é simulado.

## Android (exige *development build*; não roda no Expo Go)
| Recurso | Como | Observações |
|---|---|---|
| Silenciar notificações de todos os apps | "Não perturbe" via `NotificationManager.setInterruptionFilter` | O usuário concede o acesso à política em Configurações; ligações de emergência e alarmes não são afetados pelo filtro de prioridade. |
| Manter o app na tela | Fixar tela (`Activity.startLockTask`) | O sistema pede confirmação; o usuário sai segurando Voltar e Visão geral. É a opção mais simples e honrada pela Play Store. |
| Bloquear outros apps | `AccessibilityService` ou `UsageStatsManager` + sobreposição | A Play Store restringe esses usos e pede justificativa e declaração de dados; risco de recusa na revisão. |

Trabalho: módulo nativo Expo (Kotlin) com `requestPolicyAccess()`, `setDoNotDisturb(on)`, `startPinning()`/`stopPinning()`; *config plugin* com as permissões; *development build* (EAS); teste em aparelhos reais de fabricantes diferentes.

## iOS (exige *development build*; não roda no Expo Go nem no simulador)
- Único caminho para restringir apps: **Family Controls / ManagedSettings / DeviceActivity** (Screen Time).
- Exige o *entitlement* `com.apple.developer.family-controls`, que a Apple precisa **aprovar** por pedido, e conta Apple Developer paga.
- Trabalho: módulo em Swift com `AuthorizationCenter.requestAuthorization`, `FamilyActivityPicker` para o aluno escolher os apps e `ManagedSettingsStore.shield` ao iniciar e limpar ao encerrar; fluxo de autorização na primeira sessão; teste em aparelho real.
- Não há API para silenciar as notificações de outros apps; os "Modos de foco" do sistema são do usuário.

## Web
Só dá para manter a tela ligada (Screen Wake Lock, quando o navegador permite) e detectar a aba em segundo plano (`visibilitychange`). Bloquear outras abas ou aplicativos é impossível.

## O que falta para fazer
1. Aprovação do entitlement Family Controls pela Apple e conta Apple Developer.
2. Configurar *development builds* (EAS) para Android e iOS.
3. Módulo nativo Android (Não perturbe + fixar tela) e módulo nativo iOS (Screen Time).
4. Na tela de configuração do foco, ofertar "Restringir apps" **só** quando o módulo estiver disponível e autorizado; senão manter o aviso atual.
5. Voltar a registrar interrupções do módulo nativo, com a mesma regra da contagem atual.
6. Testar em aparelhos reais: lembretes agendados, vibração, tela ligada e `AppState` (hoje verificados só na web e por testes unitários).
