# 0002 — Tempo real com WebSocket e Postgres LISTEN/NOTIFY

**Status:** aceita para implementação na Fase 5 (2026-12-21)

## Contexto
Os canais das comunidades precisam de mensagens em tempo real. O projeto usa só Postgres; não há Redis nem broker.

## Decisão
- WebSocket do próprio FastAPI. O token de acesso vai na primeira mensagem, não na URL.
- Distribuição entre processos por `LISTEN/NOTIFY` do Postgres, enviando apenas ids (o limite do payload é de 8 kB). O conteúdo é lido do banco.
- O histórico vem por REST com cursor; ao reconectar, o cliente busca o que perdeu.
- Cada assinatura de canal passa pela mesma checagem de permissão do REST.

## Consequências
- Nenhuma infraestrutura nova.
- Serve para dezenas a centenas de conectados por canal. Acima disso, trocar por Redis pub/sub ou um broker, sem mudar o contrato com o app.
