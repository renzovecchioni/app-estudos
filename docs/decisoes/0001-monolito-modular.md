# 0001 — Monólito modular e permissões no backend

**Status:** aceita (2026-12-21)

## Contexto
O app vai de um ciclo de estudo individual a uma plataforma com rede, comunidades, tempo real e IA. É preciso crescer sem perder manutenibilidade, e sem pagar o custo operacional de microsserviços.

## Decisão
- Um único serviço FastAPI, dividido em módulos (`modules/<contexto>/` com `models`, `schemas`, `service`, `router`) e um núcleo em `core/`.
- Toda regra de acesso (quem vê o quê) é aplicada no `service`, nunca só na interface. A tela esconde, o backend decide.
- Limite de requisições em `core/ratelimit.py`: janela deslizante em memória, por IP, aplicada a login, cadastro e refresh e também a rotas de estudo, upload de arquivos e Rede (posts, comentários, denúncia, seguir, busca, resposta de questão e salvar); os baldes e limites de cada rota estão no código (`rate_limit(nome, limite, janela)`) e, para a Rede, no ADR 0008. A Fase 5 acrescentou criar comunidade, entrar, convidar, enviar mensagem e reagir (ADR 0009); o WebSocket `/ws` ainda não tem limite.

## Consequências
- Um único deploy e um único banco. Se um contexto precisar escalar sozinho, extrai-se depois.
- O limite de requisições tem limites conhecidos e **requisitos de deploy**:
  - A chave é o IP do socket. Atrás de proxy reverso todos os clientes parecem o mesmo IP, então o deploy precisa configurar proxy confiável (`uvicorn --proxy-headers` com `--forwarded-allow-ips` restrito ao proxy) e nunca confiar em `X-Forwarded-For` de qualquer origem.
  - É por processo: com mais de uma instância o limite efetivo multiplica. Ao escalar, mover para Postgres ou Redis.
  - IPv6 é contado pelo prefixo /64; a tabela tem teto de 10 mil chaves e descarta a menos recentemente ativa.
  - **NAT e CGNAT:** escolas e operadoras móveis põem muitos alunos atrás do mesmo IPv4. Limites atuais por IP: login e cadastro 10/min (proteção contra força bruta e criação em massa), refresh 120/min (exige um refresh token válido de uso único, então o risco de abuso é menor). Uma turma criando conta ao mesmo tempo na mesma rede pode passar de 10 cadastros por minuto e ver "Muitas tentativas" por até 1 minuto. Se isso aparecer na prática (Fase de Comunidades), subir o limite de cadastro ou trocar a chave por IP + e-mail com atraso progressivo.
  - **Limite por conta** (Fase 7): o login também conta falhas por e-mail (20 em 15 min, de qualquer IP) e o feed e a consulta de perfil contam por usuário (60/min). A decisão anterior era não ter, porque permite travar a conta de outra pessoa de propósito; aceitamos o bloqueio curto (até 15 min, sem estender com tentativas bloqueadas) em troca de conter a força bruta vinda de muitos IPs. Detalhes e limites em `docs/validacao/2026-12-fase-7.md` e no ADR 0011.
