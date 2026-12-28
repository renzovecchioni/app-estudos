# 0006 — Aprender: métricas, sessões de estudo e biblioteca pessoal

**Status:** aceita (2026-12-21)

## Contexto
A Fase 2 mostra desempenho por matéria, registra tempo de estudo e guarda materiais. Todo número na tela precisa ter uma definição única, ser calculado com dados reais do usuário e ficar vazio (nunca inventado) quando não há dado.

## Decisão

### Métricas (`modules/learn/service.py`)
- **Respondidas / certas / erradas:** contagem de **tentativas** (`attempts`), não de questões distintas. Errar e depois acertar a mesma questão conta duas respondidas.
- **Acerto:** certas ÷ respondidas; `null` (traço na tela) quando não há tentativa. Nunca 0% por falta de dado.
- **Acerto na 1ª tentativa:** só a primeira tentativa de cada questão (`row_number` por questão e usuário, sobre todo o histórico); depois filtra pelo período.
- **Progresso:** questões **distintas já acertadas alguma vez** ÷ questões da matéria (ou do assunto); `null` quando a matéria não tem questões. Ignora o filtro de período.
- **Horas estudadas:** soma de `study_sessions.studied_seconds`. O total e os "últimos 7 dias" **não** mudam com o período escolhido.
- **Período:** em **dias locais** do usuário (`users.timezone`). Semana = hoje e mais 6 dias antes, mês = hoje e mais 29, tudo = sem filtro. Série de tempo: 7 ou 30 pontos de dia (zerados onde não houve sessão) ou, em "tudo", buckets mensais do mês da primeira sessão até o atual. Uma sessão conta no dia local de `started_at`.
- **Escopos de questões:** `new` = sem tentativa do usuário; `wrong` = a **última** tentativa foi errada; `saved` = em `saved_questions`.

### Sessões de estudo (`POST /study-sessions`)
- Idempotente por `(user_id, client_id)`: o app gera o id uma vez e reenvia o mesmo ao tentar de novo; o servidor responde 200 com a sessão já gravada em vez de duplicar as horas.
- Limites: 1 a 43 200 s (12 h); `studied_seconds` ≤ intervalo `started_at`→`ended_at` + 5 s; fim ≤ agora + 60 s e ≥ agora − 7 dias; limite de 60 chamadas por minuto.
- O app não salva sessão com menos de 60 s.

### Biblioteca e arquivos
- Tipos de material: `note`, `link`, `pdf`, `image`. Link só `http`/`https` com host (recusa `javascript:`, `data:`, `file:`, `ftp:`).
- **Fase 6 (ADR 0010):** materiais também podem ser `mindmap` e `exercises` (corpo em JSON), com origem `ai` ou `recording`, e materiais e cartões ganharam `ai_generated` (selo "Gerado por IA"). Cliente não cria esses tipos nem marca o selo; exercícios gerados não são questões e não entram em nenhuma métrica.
- Upload: o tipo vem da **assinatura dos bytes** (PDF, PNG, JPEG, WebP), nunca do `Content-Type` nem da extensão enviados. Limite de 10 MiB por arquivo; vazio → 400, grande → 413, tipo desconhecido → 415. A chave de storage é `<id do usuário>/<uuid>.<ext>`; o nome enviado é ignorado. Desde a Fase 4, imagens perdem EXIF, GPS e XMP no upload (estrutura inválida → 422); PDF não é limpo.
- Limite do corpo: `core/bodylimit.py` recusa com 413 antes do parser multipart quando o `Content-Length` declarado ou os bytes recebidos passam de 10 MiB + 64 KiB. **O proxy reverso de produção deve repetir o mesmo teto.** O envio de áudio de aula é a única rota com teto maior (40 MiB, ADR 0010).
- Acesso: `GET /files/{id}/link` (dono, ou quem pode ver o post ou o perfil a que o arquivo pertence, ver ADR 0008) devolve um link com token `typ="file"` de 5 minutos; `GET /files/{id}/content?token=` não usa cabeçalho de autorização. Um token de arquivo nunca vale como login e um token de acesso nunca vale como link.
- Cada arquivo deveria sustentar um único uso (material, foto de perfil ou anexo de post); `PUT /me/avatar` não impõe isso (ver ADR 0008). Apagar o material apaga a linha, o `File` e os bytes; se os bytes não puderem ser apagados, a exclusão vale mesmo assim. ~~Essa exclusão não checava se o arquivo era também a foto de perfil~~ — resolvido na Fase 7: o arquivo só sai se nenhum outro lugar o usa.
- Busca na biblioteca: `%`, `_` e `\` são literais.

## Consequências / limites conhecidos
- ~~Fechar o app no meio de uma sessão de estudo perde o tempo~~ — resolvido na Fase 3: snapshot local, retomada e fila de pendentes (ADR 0007). O cronômetro livre ganhou os métodos Pomodoro e personalizado.
- Se o envio do arquivo der certo e a criação do material falhar, o arquivo fica **órfão**; o dono libera o que não usa com `DELETE /files/{id}` (204; 404 se não é dele; 409 se um material, a foto de perfil ou um post usa o arquivo; a linha é travada com `FOR UPDATE`, e os bytes saem depois do commit, best-effort: se falhar, sobram bytes órfãos). Para o abuso não encher o disco, cada usuário pode ter no máximo **20 arquivos enviados e ainda sem material** (`MAX_UNATTACHED`; acima disso, 429). A checagem é serializada por usuário com `pg_advisory_xact_lock`. O que sobrar sai sozinho: o worker apaga, a cada 5 min, o arquivo sem uso enviado há mais de **24 h** (`files/service.py::sweep_unused_files`, Fase 7). Bytes sem linha em `files` continuam sem varredura.
- O link de arquivo leva o token na URL (`?token=`), então ele pode aparecer em logs de proxy; por isso vale só 5 minutos.
- As listas de questões por escopo paginam por `offset` (20 por página, "Ver mais questões" no app); a ordem é por id, estável.
- Sessão de estudo acima de 12 h não é enviada pelo app (quase sempre cronômetro esquecido) e uma recusa 4xx definitiva do servidor oferece descartar, em vez de repetir.
- A busca de matérias ignora acento e caixa **em Python**, sobre as matérias visíveis; com milhares de matérias isso vira `unaccent` no Postgres.
- Sem `S3Storage` ainda: em produção os arquivos precisam de um storage compartilhado (ADR 0003).
- O chip "Arquivos" filtra no app (a API aceita um `kind` por vez) e a lista é limitada a 100 itens.
- Questões próprias existem só como múltipla escolha, em matérias do próprio usuário; o banco compartilhado nunca recebe questão de usuário.
