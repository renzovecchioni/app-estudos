# Operação da IA (Fase 6)

Decisões e limites: `docs/decisoes/0010-ia-provedores-cotas-privacidade-e-gravacao.md`. Nada aqui foi testado com chave real nem com o `faster-whisper` instalado.

## Variáveis (`apps/api/.env`, modelo em `.env.example`)

| Variável | Padrão | Para que serve |
| --- | --- | --- |
| `AI_PROVIDER` | `anthropic` | `echo` liga a IA de teste (texto e transcrição) |
| `ANTHROPIC_API_KEY` | vazio | sem ela as rotas que precisam do modelo dão 503 |
| `AI_MODEL_CHEAP` / `AI_MODEL_CAPABLE` | `claude-haiku-5-5` / `claude-sonnet-5-6` | precisam aceitar o parâmetro `effort` |
| `AI_PRICES_JSON` | vazio | `{"<modelo>": [entrada, saída]}` em USD por milhão; sem ele o custo fica nulo |
| `AI_DAILY_CHAT_MESSAGES` | 40 | cota por usuário |
| `AI_DAILY_GENERATIONS` | 10 | cota por usuário |
| `AI_MONTHLY_TOKENS` | 1500000 | cota por usuário |
| `AI_MONTHLY_RECORDING_MINUTES` | 600 | cota por usuário |
| `AI_MAX_QUEUED_JOBS_PER_USER` | 3 | trabalhos na fila |
| `AI_CALL_TIMEOUT_SECONDS` | 60 | prazo de uma chamada (geração e resumo usam pelo menos 180) |
| `AI_MAX_CONCURRENT_CALLS` | 8 | por processo |
| `TRANSCRIBER` | `faster-whisper` | com `echo` e provedor real, a gravação dá 503 |
| `WHISPER_MODEL` / `WHISPER_DEVICE` / `WHISPER_COMPUTE_TYPE` | `small` / `cpu` / `int8` | modelo de transcrição |
| `WHISPER_MODEL_DIR` | vazio | onde o modelo é baixado e guardado |
| `AI_LOW_LOGPROB` / `AI_HIGH_NO_SPEECH` | -1.0 / 0.6 | marca de trecho duvidoso |

## Chave
Crie em <https://console.anthropic.com> (conta com cobrança ativa), coloque em `ANTHROPIC_API_KEY` no `.env` do servidor (nunca no app nem no git) e reinicie API **e** worker. Defina um limite de gasto na própria conta.

## Sem chave: modo de teste
`AI_PROVIDER=echo` na API e no worker. Toda saída começa com `[TESTE — sem IA real]` e o app mostra um aviso. Nunca use com usuários reais.

## Worker
```bash
cd apps/api
.venv/bin/alembic upgrade head
.venv/bin/python -m estudos.worker
```
- Sem worker, gerações e gravações ficam na fila e **a retenção e a limpeza não rodam** (inclusive a dos arquivos enviados e não usados).
- Use o mesmo `.env` e o mesmo diretório de trabalho da API (o storage local é `.storage/`, caminho relativo).
- Rode **um** worker (mais de um é seguro pela fila, mas não foi exercitado em uso real). Ele processa um trabalho por vez. Encerre com SIGTERM: termina o trabalho em curso.
- Uma transcrição travada dentro do modelo só termina reiniciando o worker.

## Transcrição
```bash
cd apps/api
uv sync --extra transcription
```
- Sem o pacote, criar gravação responde 503.
- O modelo é baixado no primeiro áudio (precisa de rede) para `WHISPER_MODEL_DIR` ou para o cache padrão da biblioteca. O `small` tem na ordem de 500 MB (referência publicada, não medida aqui). O download conta no prazo da primeira transcrição; para evitar, baixe-o antes em um teste.
- Não é preciso instalar `ffmpeg`: o `faster-whisper` decodifica pelo PyAV, que traz as bibliotecas (conforme a documentação do projeto; não verificado aqui).
- Em CPU, pode ser mais lento que o tempo real em máquinas fracas. Meça antes de prometer prazo ao usuário.
- O worker segura o áudio inteiro (até 40 MiB) e o áudio decodificado na memória.

## Retenção
| O quê | Prazo |
| --- | --- |
| Rascunho de geração (`ready`, `failed`, `cancelled`) | 30 dias |
| Geração salva | não vence |
| Gravação (áudio, transcrição, resumo) | 7, 30 ou 90 dias a partir do envio |
| Gravação sem áudio enviado | 7 dias |
| Conversas do Tutor | até o usuário apagar |
| `ai_usage` (só números) | sem prazo |
| Arquivo enviado e não usado (de qualquer parte do app) | 24 h |

Materiais, cartões e posts salvos ficam. `DELETE /ai/data` apaga o conteúdo de IA de um usuário.

## Uso por usuário
```sql
select u.id, a.local_month, a.kind, a.status, a.model, count(*) as chamadas,
       sum(a.input_tokens) as entrada, sum(a.output_tokens) as saida,
       sum(a.minutes) as minutos, sum(a.cost_micros) / 1e6 as usd
from ai_usage a
join users u on u.id = a.user_id
group by 1, 2, 3, 4, 5
order by a.local_month desc, u.id, a.kind;
```
`released` não custou nada; `failed` cobrou tokens sem resposta útil; `reserved` está em andamento ou abandonada.

Falhas de trabalho: `select kind, status, attempts, last_error from jobs where status = 'failed' order by finished_at desc;`

## Proxy reverso
- Teto de corpo: **40 MiB + 64 KiB somente em `POST /recordings/{id}/audio`**; 10 MiB + 64 KiB no resto (o mesmo que `core/bodylimit.py`).
- O prazo do proxy precisa cobrir o envio do áudio em rede lenta e o Tutor (chamada de até 60 s, mais espera e leitura de PDF; use ao menos 180 s).
- A API lê o corpo do upload antes de autenticar: limite conexões e taxa no proxy.
- O rate limit é por IP do socket (ADR 0001).

## App
Permissões de câmera e microfone (`app.json`) e `expo-file-system` exigem novo development build; o Expo Go ou um build antigo não refletem a mudança.

## Não verificado sem chave
Respostas reais, tempos, custo, aceitação de `effort` pelos modelos, tamanho de saída de gerações e resumos grandes. Antes de abrir a usuários: rodar com chave um caso de cada tipo, medir a transcrição de uma aula longa e conferir o envio de arquivos em aparelho real (ADR 0010).
