# 0003 — Armazenamento de arquivos atrás de uma interface

**Status:** aceita (2026-12-21); implementação S3 pendente

## Contexto
Haverá PDFs, imagens e áudios de aula. Os bytes não devem ficar no banco, e o provedor de produção ainda não foi escolhido.

## Decisão
- Interface `Storage` (`put`, `get`, `delete`, `exists`) em `core/storage.py`, com `LocalDiskStorage` para desenvolvimento (pasta `.storage/`, fora do git).
- As chaves são validadas (sem `..`, sem barra inicial, sem espaços) e o caminho resolvido nunca sai da raiz.
- A tabela `files` guarda só metadados (dono, chave, tipo, tamanho, sha256).
- Ao **salvar** um material de um post ou canal na biblioteca pessoal, o arquivo é **copiado**: apagar o original não quebra a biblioteca nem a exclusão de dados (LGPD). A permissão é conferida no momento de salvar.
- Download só por endpoint autenticado ou URL assinada de curta duração.

## Consequências
- Para produção falta implementar `S3Storage` (R2, MinIO ou S3) e definir a conta.
- **Feito na Fase 2:** validação de upload por assinatura (PDF, PNG, JPEG, WebP), limite de 10 MiB, teto do corpo da requisição e link assinado de 5 minutos. Detalhes e limites conhecidos no ADR 0006.
