# 0001 — Monólito modular e permissões no backend

**Status:** aceita (2026-12-21)

## Contexto
O app vai de um ciclo de estudo individual a uma plataforma com rede, comunidades, tempo real e IA. É preciso crescer sem perder manutenibilidade, e sem pagar o custo operacional de microsserviços.

## Decisão
- Um único serviço FastAPI, dividido em módulos (`modules/<contexto>/` com `models`, `schemas`, `service`, `router`) e um núcleo em `core/`.
- Toda regra de acesso (quem vê o quê) é aplicada no `service`, nunca só na interface. A tela esconde, o backend decide.
- Limite de requisições em `core/ratelimit.py`: janela deslizante em memória, por IP, aplicada a login, cadastro e refresh.

## Consequências
- Um único deploy e um único banco. Se um contexto precisar escalar sozinho, extrai-se depois.
- O limite de requisições tem limites conhecidos e **requisitos de deploy**:
  - A chave é o IP do socket. Atrás de proxy reverso todos os clientes parecem o mesmo IP, então o deploy precisa configurar proxy confiável (`uvicorn --proxy-headers` com `--forwarded-allow-ips` restrito ao proxy) e nunca confiar em `X-Forwarded-For` de qualquer origem.
  - É por processo: com mais de uma instância o limite efetivo multiplica. Ao escalar, mover para Postgres ou Redis.
  - IPv6 é contado pelo prefixo /64; a tabela tem teto de 10 mil chaves e descarta a menos recentemente ativa.
  - **Não há limite por conta** (e-mail) de propósito: ele permitiria travar a conta de outra pessoa de propósito. Se virar necessidade, usar atraso progressivo e não bloqueio.
