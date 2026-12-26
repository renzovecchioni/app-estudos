# 0004 — Camada de IA com provedores trocáveis e controle de custo

**Status:** aceita (2026-12-21); implementada na Fase 6 com as mudanças abaixo (2026-12-26). Detalhes no ADR 0010.

## Contexto
O tutor, a geração de materiais e a gravação de aulas dependem de modelos externos, com custo por uso. Não queremos acoplar o produto a um fornecedor nem expor dados do estudante sem necessidade.

## Decisão
- Protocolos `LLMProvider` (texto, visão, streaming), `Transcriber` e `Embedder`; um roteador escolhe o modelo por camada de custo (barato para tarefas simples, capaz para tutor e geração longa). IDs de modelo vêm de configuração.
- Primeiro adaptador: Anthropic (`ANTHROPIC_API_KEY` só no backend). Transcrição local com faster-whisper, em worker assíncrono.
- Quotas diárias e mensais por usuário, conferidas **antes** de cada chamada, e tabela `ai_usage` com tokens e custo.
- O contexto enviado ao modelo é montado por um `ContextBuilder` apenas com fontes que o usuário autorizou (matéria atual, erros recentes do assunto, materiais escolhidos). Nunca o perfil inteiro.
- Material gerado leva `ai_generated = true` e é rotulado na interface, separado do banco oficial de questões.
- Sem chave configurada, os endpoints respondem 503 com mensagem clara. Nenhuma resposta de IA é simulada como se fosse real.

## Consequências
- A Anthropic não oferece embeddings: se for preciso busca semântica (RAG), usa-se um modelo local e `pgvector`. Só entra se o contexto direto não bastar.
- Preço, limites gratuitos e custo máximo por usuário continuam decisão de produto em aberto.

## Atualização da Fase 6
- O protocolo `LLMProvider` ficou com texto e visão, **sem streaming**: a resposta vem inteira.
- **Sem RAG:** não há `Embedder` nem `pgvector`; o contexto direto (matéria, questão, materiais escolhidos, histórico opcional) bastou para esta fase.
- Duas camadas (`cheap` e `capable`), cotas reservadas antes da chamada e `ai_usage` como previsto. Os números das cotas são provisórios.
- `AI_PROVIDER=echo` existe só para desenvolvimento e marca toda saída como teste.
- Nada foi exercitado com chave real.
