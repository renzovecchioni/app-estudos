# 0002 — Tempo real com WebSocket e Postgres LISTEN/NOTIFY

**Status:** implementada na Fase 5 (aceita em 2026-12-21, contrato final em 2026-12-24)

## Contexto
Os canais das comunidades (ADR 0009) precisam de mensagens em tempo real. O projeto usa só Postgres; não há Redis nem broker.

## Decisão
- WebSocket do próprio FastAPI, em `/ws` (`modules/communities/ws.py`). O token de acesso vai no primeiro quadro, nunca na URL, que acaba em logs.
- Distribuição entre processos por `LISTEN/NOTIFY` do Postgres, no canal `estudos_events`. Cada processo tem um `Hub` (`core/realtime.py`) com uma conexão dedicada em `LISTEN` e entrega aos seus próprios assinantes.
- O aviso leva **só ids**. O conteúdo vem sempre do REST, onde a permissão é conferida.
- O `pg_notify` é emitido **na transação da escrita** (`communities/events.py`): dispara depois do commit e nunca num rollback.
- A leitura do canal é conferida ao assinar e **de novo a cada entrega**. Quem a perdeu recebe `revoked` no lugar do evento. Se a conferência falha, nada é entregue e as conexões do canal fecham com 1011.

### Contrato
Quadros em JSON, de até 4 KB na entrada.

| Do cliente | Resposta |
| --- | --- |
| `{"type":"auth","token"}`, primeiro quadro, em até 10 s | nenhuma se válido; senão, fecha |
| `{"type":"subscribe","channel_id"}`, até 20 por conexão | `{"type":"subscribed","channel_id"}` ou `{"type":"error","code"}` com `not_found`, `too_many` ou `bad_request` |
| `{"type":"unsubscribe","channel_id"}` | nenhuma |

- `not_found` é idêntico para canal inexistente e proibido.
- O servidor envia `{"type":"event","channel_id"}` (algo mudou no canal) e `{"type":"revoked","channel_id"}` (perdeu o acesso; a assinatura já foi encerrada).
- Leia a lista **depois** de `subscribed`: o que foi confirmado antes não gera evento.

| Fechamento | Significado | O app |
| --- | --- | --- |
| 4400 | quadro inválido | não reconecta; usa polling |
| 4401 | sem autenticação, token inválido ou vencido | renova o token e reconecta |
| 4429 | mais de 5 conexões do usuário | tenta de novo, com espera crescente |
| 1001, 1012 | servidor encerrando ou reiniciando | reconecta |
| 1011, 1013 | erro interno; cliente lento demais | reconecta |

- **No app** (`src/api/realtime.ts`): uma conexão por canal aberto e em foco. Ao assinar e a cada evento, relê a primeira página (rajadas de 300 ms viram uma leitura). Sem tempo real, faz **polling de 10 s** e continua tentando conectar, com espera de 1 a 30 s.
- Se o ouvinte do Postgres cai, o servidor reconecta com espera crescente e manda um evento a cada canal assinado, porque não há como saber o que se perdeu. A API sobe e funciona sem o ouvinte.

## Consequências
- Nenhuma infraestrutura nova.
- Serve para dezenas a centenas de conectados por canal: cada evento custa uma consulta por processo e uma releitura por assinante. Acima disso, trocar por Redis pub/sub ou um broker, sem mudar o contrato com o app.
- **Requisitos de deploy:**
  - O proxy precisa repassar o upgrade de WebSocket e ter tempo ocioso maior que o ping do uvicorn (20 s por padrão); senão as conexões quietas caem.
  - Rodar o uvicorn com `--ws-max-size 4096`. Sem isso ele guarda até 16 MB antes de a API recusar o quadro; com isso, o excesso fecha com 1009, não 4400.
  - A conexão do `LISTEN` precisa ser direta ao Postgres: não funciona atrás de PgBouncer em modo transação.
- Os limites são **por processo**: com várias instâncias, o teto de 5 conexões por usuário multiplica. Uma conexão de rede perdida ocupa a vaga até o ping expirar.
- **Pendente antes do lançamento:** limite de taxa em `/ws` e a conferência por evento, que usa o mesmo pool de conexões do REST (ADR 0009).
- **Não verificado:** funcionamento atrás de proxy reverso, com várias instâncias e com muitos assinantes.
