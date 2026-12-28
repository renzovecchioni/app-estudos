# 0010 — IA: provedores, cotas, privacidade, tutor, geração e gravação de aula

**Status:** aceita e implementada na Fase 6 (2026-12-26). **Não verificada com serviços reais** (ver "O que não foi verificado"). Complementa o ADR 0004; operação em `docs/ia-operacao.md`.

## Contexto
A aba IA tem Tutor, Criar materiais e Gravar aula. O custo é por uso, o público inclui menores e o que o aluno envia sai do servidor para um provedor externo.

## Decisões

### Provedores (`modules/ai/providers/`)
- Texto e visão: Anthropic, só no backend. Transcrição: `faster-whisper` local, no worker (extra opcional `transcription`). O áudio nunca vai ao provedor de texto.
- **Sem chave, sem IA de mentira:** `AI_PROVIDER=anthropic` (padrão) sem `ANTHROPIC_API_KEY` responde 503 nas rotas que precisam do modelo. `AI_PROVIDER=echo` é só para desenvolvimento: saídas começam com `[TESTE — sem IA real]`, `GET /ai/usage` devolve `is_test`, o app mostra aviso fixo e o uso grava `model="echo"`. `TRANSCRIBER=echo` com o provedor real conta como indisponível (503).
- Duas camadas de custo (`ai/tiers.py`): `capable` para Tutor, resumos, guias, revisão, exercícios, simulado e resumo de aula; `cheap` para flashcards, mapa mental e reparo de JSON. Os ids vêm de `AI_MODEL_CHEAP` e `AI_MODEL_CAPABLE`.
- **Sem streaming:** a resposta vem inteira. **Sem RAG, embeddings ou `pgvector`:** o contexto é montado direto.
- O adaptador faz uma nova tentativa (conexão, 429, 5xx), limita chamadas simultâneas (`AI_MAX_CONCURRENT_CALLS`) e sempre envia `output_config.effort`. `max_tokens` enviado = teto visível + folga de raciocínio (low 1024, medium 4096, high 8192).
- Recusa, resposta vazia e `max_tokens` não são sucesso nos trabalhos do worker (`refused`, `provider_error`, `output_too_long`). No Tutor, resposta cortada é entregue com `truncated=true`.

### Consentimento e idade
- `ai_consents` (versão `"2026-12-26"`). Aceite ativo = não revogado **e da versão atual do texto** (`consent.is_active`, a única definição): mudar o texto pede versão nova e todos aceitam de novo antes do próximo uso (o app avisa que os termos mudaram). Sem aceite ativo, 403 `consent_required` em toda rota de IA e de gravação, exceto `GET/PUT/DELETE /ai/consent`, `GET /ai/usage`, `GET/PUT/DELETE /ai/preferences` e `DELETE /ai/data`. Revogar bloqueia novos usos e não apaga conteúdo.
- `PATCH /ai/consent {use_history}` muda só o histórico de um aceite ativo e nunca reativa um revogado (403 `consent_required`); é o que o botão de histórico do app usa. `PUT` é só o aceite.
- Menor restrito (ADR 0005) usa Tutor, Criar materiais e Gravar aula; **o histórico de erros nunca entra no contexto dele** (403 ao tentar ligar; a regra é reconferida na leitura). Regra única em `ai/policy.py` (`can_use_history`, `can_record_lesson`, hoje sempre `True`).

### Cotas (`ai/quota.py`)
- Padrões provisórios: 40 mensagens/dia, 10 gerações/dia, 1.500.000 tokens/mês, 600 minutos de gravação/mês, 3 trabalhos na fila. Dia e mês no fuso do usuário.
- Reservar (com `pg_advisory_xact_lock` por usuário e commit), chamar **sem transação nem conexão**, acertar. Reserva sem acerto deixa de contar em 15 min (gravação: 6 h). Estourou: 429 com `Retry-After`.
- Cobrança: falha sem uso informado (timeout do provedor, conexão, 429, 5xx) devolve tudo no chat, na geração e nos tokens do resumo de aula, **mas não os minutos de gravação**: eles são cobrados quando a transcrição rodou (mesmo que o resumo falhe) ou estourou o prazo, e, em `duration_mismatch`, pelos declarados; voltam quando a falha é da preparação (áudio ausente, `duration_unknown`, prazo de leitura) ou do transcritor nas 3 tentativas. Resposta cobrada e inútil conta os tokens no mês e devolve a mensagem ou geração do dia.
- Gravação usa **uma** reserva: a transcrição acerta os minutos e o resumo acerta os tokens. O reparo de JSON tem reserva própria.
- `cost_micros` só é preenchido com `AI_PRICES_JSON`. Preço e plano pago continuam em aberto.

### Contexto (`ai/context.py`) e privacidade
- Entra só: matéria e assunto, questão escolhida, materiais escolhidos (notas e texto de PDF, até 3 e 8.000 caracteres), histórico (opt-in, adulto) e preferências **declaradas**. O servidor nunca acrescenta por conta própria nome, `username`, e-mail, nascimento, bio, posts, mensagens ou dados de outros.
- **Exceção: o que o aluno escolhe enviar pode ter conteúdo de terceiros.** Em um post de questão da Rede, "Perguntar ao Tutor" preenche o campo com o enunciado e as alternativas escritos por outro usuário (`questionDraft`), que vão ao provedor externo quando o aluno toca em enviar. O mesmo vale para o que ele colar e para o que copiar para a própria biblioteca (posts e mensagens salvos) e depois escolher como material. O texto do aceite e o cartão do app dizem isso: o app não **acrescenta por conta própria** posts, mensagens nem dados de outros, mas o que o aluno escolhe enviar vai como está e pode ter conteúdo de outras pessoas.
- O teto de tamanho nunca corta em silêncio: `sources_used` diz "2 materiais (só a parte inicial)" (também quando um material ficou inteiro de fora) e "gravação (parte inicial)".
- Texto de usuário, material, PDF e transcrição vai delimitado e é tratado como dado. Saída de IA é texto puro no app, com o selo "Gerado por IA".
- Nenhum prompt, resposta, transcrição ou nome de arquivo vai para log; o engine usa `hide_parameters` e um `handle_error` que corta a mensagem do banco.
- O que é de outro usuário responde 404.

### Tutor
- Modos `free`, `explain`, `steps`, `hint` (nível 1 a 3, só o próximo passo), `similar`, `topic`, `check`. Gabarito e solução oficial só em `explain` e `steps`, e só para questão do catálogo. Conversar não cria tentativa nem conta como estudo.
- Texto até 4.000 caracteres; até 3 imagens (5 MiB cada) e 1 PDF (30 páginas, 20.000 caracteres). Histórico de 12 mensagens, 100 por conversa, 200 conversas.
- PDF: extração em até 2 threads por processo, fila de 8 (acima: 503 `busy`), prazo de 10 s, sem conexão do banco presa.
- **Idempotência** (Fase 7): o envio leva um `client_id` opcional, gravado na pergunta (único por conversa) e na reserva de cota (único por usuário entre `reserved` e `settled`). Repetir devolve a troca gravada, sem reservar cota nem chamar o provedor; com a primeira ainda no provedor, 409 `in_progress`; depois de falha (`failed` ou `released`) a mesma chave pode ser usada de novo. A mesma chave em outra conversa dá 409 `client_id_reused`. Consentimento e posse são conferidos como em qualquer envio (403, 404).
- A resposta só sai do chat por ato do dono: salvar como nota na matéria ou publicar na Rede (`ai_message_id`, que marca `posts.ai_generated`). O selo acompanha a cópia do post para a biblioteca.

### Geração de material
- Tipos `summary`, `flashcards` (até 40), `mindmap` (profundidade 4, 60 nós), `exercises` (20), `simulado` (30), `guide`, `exam_review`. Fontes: até 3 materiais, texto de 6.000 caracteres, gravação pronta (transcrição até 60.000 caracteres) ou só o assunto.
- Trabalho no worker; saída validada por esquema; um reparo barato; rascunho editável, vence em 30 dias. Salvar vale uma vez.
- Material gerado **nunca** vira linha de `questions` e nunca entra em estatística, revisão ou sequência.

### Gravação de aula
- `created → queued → transcribing → summarizing → ready | failed`. Exige aceite da gravação além do de IA. Até 5 em aberto, 200 notas de 500 caracteres.
- Áudio enviado uma vez: até 120 min e 40 MiB, tipo pela assinatura (m4a, webm, ogg, wav, mp3). Só o dono lê (fora de `_READ_GRANTS`).
- Antes de transcrever, a duração é medida pelos pacotes: desconhecida → `duration_unknown` (cota devolvida); acima de `declarado × 1,1 + 1 min` ou de 121 min → `duration_mismatch` (cobra os declarados).
- Trechos com baixa confiança são marcados com `[?]`; o resumo cita `refs` e itens só apoiados neles saem com `needs_review`. Resumo até 120.000 caracteres de transcrição (`truncated`).
- Retenção 7, 30 (padrão) ou 90 dias a partir do envio; o worker apaga áudio, trechos, resumo e linha. Cadastro sem áudio vence em 7 dias. O que foi salvo fica.
- Salvar vale uma vez por (gravação, matéria). Da gravação que **falhou** e tem transcrição dá para salvar só a transcrição (`parts=["transcript"]`); ela vence no mesmo prazo de guarda. Quem a salva e depois tem sucesso ao tentar de novo só consegue salvar o resumo em outra matéria.

### Trabalhos
`jobs` no Postgres, `FOR UPDATE SKIP LOCKED`, 3 tentativas com espera de 30 s × 2ⁿ, batimento de 60 s, posse reconferida antes do commit, `running` há mais de 15 min volta à fila. Handlers são idempotentes. Manutenção a cada 5 min.

### Exclusão
Apagar conversa, geração, gravação ou `DELETE /ai/data` remove linhas, trechos e bytes. Materiais salvos e posts ficam; `ai_usage` fica (só números). **A rota de exclusão de conta, quando existir, tem de chamar `delete_all_ai_data` antes da cascata**, ou os bytes ficam no storage.

## Limites conhecidos

### Segurança, custo e conteúdo
- Rate limit por IP em memória (ADR 0001). Injeção de prompt só **mitigada**. Não há moderação da saída.
- Cotas são provisórias e o custo não é cobrado. Provocar timeouts gera gasto não contabilizado.
- Menor usa a IA e pode gravar aula; consentimento dos responsáveis e de quem tem a voz gravada continua pendente.
- Envio `multipart/*` sem token de acesso válido leva 401 antes de o corpo ser lido (`core/bodylimit.py`, só o token, sem banco). Token válido de usuário que não existe mais, e corpo que não é multipart (JSON, `urlencoded`), ainda são lidos até o teto da rota antes do 401.
- Um só usuário pode ocupar as 8 vagas de extração de PDF e causar 503 nos anexos dos outros.
- Envio concorrente pode passar um pouco das 100 mensagens por conversa. Sem `client_id` não há deduplicação, e com ele o corpo repetido não é comparado com o original.
- A repetição de um `client_id` não traz `sources_used`, `truncated` nem `pdf_truncated` (não são guardados), e responde 503 se a IA estiver sem chave.
- Processo morto durante a chamada: a mesma chave responde `in_progress` até a reserva vencer (15 min). Se a chamada passar desse prazo e uma repetição gravar antes, a original devolve a troca da repetição e só os tokens dela contam.
- `DELETE /ai/data` mantém aberta a reserva de chat com menos de 15 min (a chamada pode estar em andamento); se ela morreu, a cota do dia só volta quando a reserva vence.
- Gerações **salvas nunca expiram** (o texto colado é limpo, o resultado fica).

### Desempenho e operação
- **Um worker, sequencial:** uma transcrição longa segura as gerações de todos. Prazos: transcrição 600 s + 2× a duração (cerca de 4 h no pior caso); geração e resumo 240 s **por chamada** (com o reparo, cerca de 8 min). Passado o prazo, a thread do Whisper só para no próximo trecho.
- Whisper em CPU é lento (não medido). O modelo carrega (e baixa) no primeiro áudio, dentro do prazo da transcrição; não há pré-carga.
- Memória: o upload e o worker carregam o arquivo inteiro na RAM, e o modelo decodifica o áudio inteiro. A duração por pacotes pode ficar abaixo da decodificada. Não há processo isolado nem limite de memória.
- PDF: o prazo de 10 s só é conferido entre páginas, então o total é o prazo mais uma página.
- Erro do transcritor nas 3 tentativas devolve a cota: um arquivo que quebre o transcritor tarde gasta CPU sem cobrar.
- A espera por vaga no limite de chamadas simultâneas não tem prazo.
- Orçamento visível da geração (Fase 7): `summary`, `guide` e `exam_review` 6000 tokens, `mindmap` 5000, 150 por flashcard e 450 por exercício ou questão de simulado (mais 300 fixos). Nos três documentos o modelo é limitado a 12 seções de 900 caracteres (prompt e esquema; acima disso vai para o reparo); a edição do aluno e rascunhos já gravados seguem os tetos de 30 seções, 8000 caracteres cada e 20 mil no total. Nos demais tipos e no checklist os tetos do esquema continuam maiores que o orçamento: resposta muito longa ainda pode falhar com `output_too_long` (devolve a cota diária; os tokens contam no mês). Nada disso foi medido com o modelo real, nem o tempo de um simulado de 30 questões contra o prazo de 180 s por tentativa (240 s no total).
- Bytes órfãos se o storage falhar depois do commit (a varredura da Fase 7 só cobre linhas de `files`). S3 continua pendente.
- Um trabalho na fila há mais de 15 min (worker parado) deixa de contar na cota até rodar. Linhas de `jobs` não são apagadas.
- Gravação cujo resumo falha com `output_too_long` mantém a transcrição legível e salvável, mas não serve de fonte para gerar material (a nota salva serve).

### App
- Só o envio ao Tutor tem chave de idempotência. Nos outros POSTs (geração, gravação, conversa), após falha de rede incerta o app relê o servidor antes de reenviar, e uma geração idêntica recente pode ser confundida com a nova.
- No Tutor, "Tentar de novo" repete o mesmo `client_id`; com `in_progress` o app relê a conversa por até cerca de 1 min e devolve o botão. Depois de um envio incerto, "Editar mensagem" só gera outra chave se o conteúdo mudar (aí, se a original também for respondida, as duas ficam na conversa), e Voltar não apaga os anexos: eles ficam guardados para a conversa e só são apagados quando outra conversa do Tutor é aberta.
- Sem nova tentativa automática de rede além do que está acima; o reenvio é manual.
- ~~O acompanhamento (polling) não para ao ir para segundo plano~~ — resolvido na Fase 7: `focusManager` ligado ao `AppState` (`lib/useAppFocus.ts`); não conferido em aparelho.
- Gravação: se o app for morto, o áudio daquela aula se perde para o envio e o arquivo fica no cache privado até a próxima gravação, login ou saída.
- Desde a Fase 7 o app renova o token antes de enviar o áudio (espera até 20 s), mas só se o token de acesso tiver 5 min de vida ou menos (ou `exp` ilegível). Um envio que demore mais que o que resta ao token (entre 5 e ~15 min) ainda pode receber 401 no fim e reenviar tudo uma vez. Se uma renovação (esta ou qualquer outra) troca o refresh token e a resposta se perde, a seguinte conta como reuso: a sessão cai e o áudio não enviado é apagado.
- Envio de arquivo no nativo: o `fetch` do Expo (SDK 58) recusa a parte `{uri, name, type}` do `FormData`, então **todo** upload (`useUploadFile` e o áudio) passa por `uploadWithProgress` (`XMLHttpRequest`). Verificado por teste e na leitura do código do Expo, **não em aparelho**.
- Sair da tela do Tutor de certas formas deixa arquivos enviados e não usados contando no teto de 20 até a varredura (24 h, Fase 7).
- Câmera, microfone e `expo-file-system` exigem **novo development build**.

## O que não foi verificado
- Nenhuma chamada com chave real da Anthropic: qualidade, tempos, tamanhos de saída e se os modelos configurados (em especial `claude-haiku-5-5`) aceitam `effort`. Modelos que o recusam não podem ser usados em `AI_MODEL_*`.
- `faster-whisper`/PyAV não foram instalados: carga do modelo, decodificação, medida de duração e tempos.
- Nada em aparelho real; no navegador, a validação desta fase foi por Jest e `tsc`.
