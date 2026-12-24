# 0008 — Rede: visibilidade, denúncias e moderação

**Status:** aceita (2026-12-23); moderação humana, consentimento parental e verificação de idade pendentes

## Contexto
A Fase 4 abre a aba Rede: perfil público, seguir, publicações de sete tipos, feed, comentários, apoio, salvar, compartilhar, denunciar, bloquear e busca. O público tem de 12 a 25 anos (ADR 0005), então a regra de quem vê o quê vale no servidor, em um lugar só, e a Rede nunca devolve a outro usuário dado de desempenho, e-mail, data de nascimento ou fuso. Este ADR registra as definições, as decisões que o código aplica e os limites que quem mantiver a Rede precisa conhecer. Código: `modules/profiles` (perfil, seguir, bloquear, regras puras), `modules/social` (posts, feed, comentários, busca, salvar) e `modules/moderation` (denúncias).

## Decisão

### Quem pode o quê
- **Pode participar:** não é menor restrito (18 anos ou mais **e** com data de nascimento) **e** tem `username`. Publicar, comentar e seguir exigem participar. Ler, apoiar, salvar, denunciar, bloquear e responder questão **não** exigem.
- **Pode publicar:** pode participar **e** tem perfil `followers` ou `public`. Adulto com perfil `private` (o padrão) não publica, e a tela explica o motivo.
- **Menor restrito** (menor de 18 ou sem data de nascimento) só lê o que é público, apoia, salva, denuncia, bloqueia e responde questões. Não publica, não comenta, não segue, não é seguido, não tem foto e não aparece na busca. Quando a data de nascimento passa a ser de menor (ou é apagada), `PATCH /me` na mesma transação devolve o perfil a `private`, limpa a foto e apaga os seguimentos nos dois sentidos; os posts antigos somem para os outros porque a audiência é calculada na leitura. Interação entre menores e comunidades privadas por convite ficam para a Fase 5.
- Quem tem 18 anos ou mais mas apagou o `username` deixa de participar, mas `PATCH /me` **não** apaga os seguimentos dele: a leitura continua protegida (um seguidor que não participa não ganha acesso a posts `followers`), e o vínculo continua gravado como `accepted`; ele só some das listas e das contagens dos outros enquanto a pessoa não tiver `username` (o filtro `participant_filter` é aplicado na leitura, então volta a aparecer se o `username` voltar). É decisão de produto ainda não revisitada.

### Visibilidade (regra única)
- **Audiência efetiva de um post** é a mais restrita entre a do post e a do perfil **atual** do autor: perfil `private` → só o autor; post `public` em perfil `public` → qualquer pessoa logada; qualquer outra combinação → seguidores aceitos que ainda participam, e o autor.
- **Pode ver o post:** é o autor, ou não há bloqueio entre os dois, o post não está apagado nem oculto e a audiência permite. Post oculto continua visível ao autor com o rótulo "Em análise"; post apagado some para todos.
- A regra existe em duas formas que precisam dar o mesmo resultado: a função pura `profiles/policy.py::can_view_post` e o predicado SQL `social/visibility.py::visible_posts`. `tests/test_visibility_parity.py` percorre o produto cartesiano das dimensões (autor, visibilidade do post e do perfil, tipo de visitante, bloqueio em cada sentido, ocultação, apagamento) e quebra se alguma combinação divergir. Toda rota que devolve post, comentário ou arquivo passa por `visible_posts`/`get_visible_post`; as matrizes `tests/post_routes.py` e `tests/comment_routes.py` listam as rotas e checam o 404 em cada uma. **Rota nova que lê post entra nessas listas.**
- **404, nunca 403**, para o que o usuário não pode ver (post, comentário, perfil, arquivo, bloqueio, denúncia): não revela que existe. Os 403 são só sobre o **próprio** usuário (menor tentando publicar, comentar, seguir ou mudar a visibilidade).
- **Perfil visível a um visitante:** `public` ou `followers` mostram nome, `username`, bio, foto, interesses e contagens de seguidores e seguindo; `private` responde 404 aos outros. Num perfil `followers`, quem não segue vê o cabeçalho (para poder pedir) mas recebe 404 nas listas de seguidores e seguindo. Contagens: quem **não vê as listas** (perfil `followers` sem seguimento aceito) recebe o mesmo número que qualquer outro visitante, sem descontar os bloqueios dele (só seguimentos aceitos de quem participa e não é `private`); se descontasse, bloquear alguém e ver o número mudar revelaria quem segue. Quem **vê as listas** (o dono, qualquer visitante de perfil `public` e o seguidor aceito de perfil `followers`) recebe o tamanho delas, que já desconta os bloqueios de quem olha.

### Seguir e bloquear
- Seguir perfil `public` fica `accepted` na hora; perfil `followers` fica `pending` até o dono aceitar. Perfil `private`, menor, sem `username`, bloqueado → 404. Seguir a si mesmo → 422. Seguir e bloquear o mesmo par são serializados por trava (`pg_advisory_xact_lock` no par), então um seguimento não sobrevive a um bloqueio concorrente.
- **Bloquear** apaga os seguimentos nos dois sentidos, e os dois deixam de ver um ao outro em perfil, feed, busca, comentários e posts. O bloqueado recebe o mesmo 404 de um perfil inexistente. Desbloquear **não** restaura os seguimentos apagados.
- As listas de seguidores e seguindo escondem perfis `private`, quem não participa (menor ou sem `username`) e bloqueados de quem olha. A única exceção do dono da lista é o filtro de `private`: ele vê também quem virou privado depois, para poder bloqueá-lo; não participantes e bloqueados continuam fora para ele também.

### Publicações
- Tipos: `text`, `doubt`, `question`, `summary`, `material`, `achievement`, `routine`. Título ≤ 120, corpo ≤ 5000, até 4 anexos (PNG, JPEG, WebP ou PDF). `text` exige corpo ou anexo; `doubt`, `summary` e `material` aceitam título, corpo ou anexo (uma dúvida só com a foto do exercício é um caso real); `routine` exige ao menos uma imagem; `question` exige o objeto `question` (título e corpo são opcionais). Matéria e assunto, quando informados, são do catálogo ou do próprio autor e o assunto pertence à matéria.
- **Questão no post:** enunciado ≤ 1000 e, opcionalmente, 2 a 6 alternativas distintas com `correct_index` (vêm juntos ou nenhum) e explicação. Com alternativas é respondível; sem, é só discussão. `correct_index` e explicação **só vão para o autor e para quem já respondeu**. A primeira resposta de cada usuário é definitiva e a corrida entre respostas devolve a primeira. Essa resposta **não** cria tentativa, erro, revisão nem atividade: a questão de post não é do banco oficial e fica fora de todas as estatísticas e da sequência. A contagem de respostas do post não inclui a do autor.
- **Conquista:** o cliente envia só o tipo (`streak` ou `week_study`); o **servidor** calcula o valor com os dados reais do autor e grava um retrato `{type, value, unit, computed_at}` que não muda depois. `streak` exige sequência atual de 3 dias ou mais; `week_study`, 60 minutos ou mais nos últimos 7 dias locais. Sem o mínimo, 422 "Ainda não há o que compartilhar". Publicar é o consentimento daquele dado; nenhum outro dado de desempenho sai pela Rede.
- **Texto é sempre texto puro:** sem HTML, sem markdown e sem link clicável, nos posts, nos comentários e nas denúncias.
- **Compartilhar** abre a folha do sistema com título, trecho e autor, **sem link** (não há site público), e só posts com audiência efetiva pública oferecem o botão.
- Apagar post é lógico (`deleted_at`); não há edição de post.

### Comentários
- Corpo de 1 a 2000. Há **um nível** de resposta: responder a uma resposta anexa ao comentário de topo. O autor do post apaga qualquer comentário do próprio post; cada um apaga os seus. Apagar é lógico: um comentário com respostas aparece como "Comentário removido", sem autor nem texto.
- Em post `doubt`, **só o autor do post** marca `helpful` (várias) ou `accepted` (uma por post, garantida por índice único parcial e por trava do post); marcar de novo troca ou limpa a marca.
- O comentário oculto pela moderação ou de um autor bloqueado vira o mesmo "removido" do apagado quando há resposta legível, para a solução aceita de um terceiro não sumir junto e para a tela não distinguir os casos.

### Feed
- **Seguindo:** posts visíveis dos autores seguidos (aceitos) e os próprios, mais novos primeiro, cursor opaco (`core/pagination.py`), 20 por página.
- **Para você:** posts visíveis, não próprios, dos últimos 14 dias, até 200 candidatos mais recentes, ordenados por `score = recência (0 a 10) + 5 se a matéria está entre as matrículas + 3 se o autor é seguido + min(5, 0,5 × apoios + 1 × comentários)`; empate, o mais novo. Paginação por `page` de 0 a 4, 20 por página, no máximo 100 posts por consulta. A função de pontuação é pura (`social/ranking.py`).
- Nenhum feed aprende interesse; o "Para você" é deliberadamente simples.

### Salvar
- **Marcador** (`saved_posts`, lista "Salvos") e **salvar na matéria** são coisas separadas. Salvar na matéria copia o conteúdo para a biblioteca do usuário (`materials` com `origin="post"`, `source_post_id` e `source_label="@autor"`): post só com texto vira nota; **cada anexo vira um material com cópia dos bytes** no storage, em nome do novo dono, de modo que apagar o post ou o original não afeta a cópia (ADR 0003). Exige poder ver o post e matéria visível ao usuário. Repetir o mesmo post na mesma matéria dá 409 para o post inteiro (índice único com `materials.source_position`). A cópia de imagem passa pela limpeza de metadados, e a questão de post nunca revela o gabarito no material.
- A operação é atômica com compensação: se algo falha depois de gravar bytes, eles são apagados; falha de armazenamento responde 503.

### Arquivos e imagens
- Um arquivo deixa de ser só do dono: é legível por quem pode ver o post a que ele pertence (`files/service.py::get_readable_file`, lista `_READ_GRANTS`) e a foto de perfil atual é legível por quem pode ver o perfil. Post oculto, apagado, de perfil privado ou com bloqueio não libera o arquivo. O link assinado de 5 minutos (ADR 0006) continua sendo o único modo de baixar.
- **Limpeza de metadados no upload** (`core/imagemeta.py`): toda imagem enviada perde EXIF, XMP, IPTC, GPS, C2PA e comentários por **lista de permissão**, sem recodificar e sem dependência nova. Arquivo de imagem com estrutura inválida dá 422.
- `DELETE /files/{id}` (só o dono, 404 uniforme, 409 se um material, a foto de perfil ou um post usa o arquivo) libera arquivos não usados; o app o chama ao remover um anexo ou cancelar o rascunho.

### Denúncia e ocultação
- Alvo: `post`, `comment` ou `user`. Motivo: `spam`, `abuso`, `inadequado`, `menor` ou `outro`; detalhes ≤ 500, texto puro. Só se denuncia o que se pode ver (senão o mesmo 404 de um alvo inexistente) e só depois vem o 422 de "é o seu". Quem é menor ou não tem `username` pode denunciar. Uma denúncia por (denunciante, alvo): repetir devolve a existente, também sob concorrência (`uq_reports_reporter_target`). Denúncia nenhuma é legível por rota.
- **Ocultação automática:** post ou comentário com **3 denunciantes distintos** com denúncia aberta fica oculto (`hidden_at`) na mesma transação, com trava da linha do alvo (sem ela, três denúncias simultâneas nunca somariam). O autor vê o seu com "Em análise". Denúncia de `user` só entra na fila: não oculta ninguém.
- **Revisão do operador** (`apps/api/scripts/reports.py`: `list`, `hide`, `restore`, `dismiss`): `hide` marca as denúncias abertas do alvo como `actioned`; `restore` limpa `hidden_at` e as marca como `dismissed`; `dismiss` dispensa uma denúncia sem tocar no conteúdo. Alvo já revisado (alguma denúncia `dismissed` ou `actioned`) **não é mais ocultado automaticamente**, para três contas novas não desfazerem uma restauração. Nada disso reabre conteúdo apagado.
- **Não há painel, rota de moderação nem responsável definido.**

### Busca
- `GET /search?q=&type=`: `q` de 2 a 80 caracteres, normalizada sem acento e sem caixa (`core/text.py::normalize_search`, a mesma regra de `users.search_text`), 10 itens por tipo, `%` e `_` valem como texto. Tipos: `users` (adultos com `username`, perfil não `private`, não bloqueados em nenhum sentido, nunca o próprio), `posts` (só os que o usuário pode ver), `subjects`, `topics` e `questions` (só o que o usuário já vê hoje: catálogo e o próprio). Foto só aparece no resultado se for legível.

### Limites de abuso
- 30 posts por usuário a cada 24 h (429), serializado por trava por usuário. Por IP e em memória: `post` 6/min, `comment` 20/min, `report` 10/min, `follow` 30/min (compartilhado entre seguir, deixar de seguir e responder pedido), `search` 30/min, `answer` 60/min, `save_post` 30/min. O limitador é do ADR 0001; limite por usuário fica para a Fase 7.

## Consequências / limites conhecidos

### Moderação
- **Quem modera, e em quanto tempo, não está definido.** Sem isso, a ocultação automática é o único freio, e o operador só alcança as denúncias pelo script.
- **Brigading e contas falsas:** três contas quaisquer ocultam conteúdo alheio, sem filtro de idade da conta nem de participação (decisão registrada: filtrar mudaria a regra de produto e desprotegeria menores). Vários cadastros no mesmo IP não são freados individualmente pelo limitador. O remédio é revisão humana rápida e, na Fase 7, limite por conta.
- Um único `dismiss`, mesmo de denúncia frívola, desliga a ocultação automática daquele alvo **para sempre**. Um `hide` seguido de `restore` sem denúncia aberta não deixa rastro, e esse alvo continua sujeito à ocultação automática.
- `uq_reports_reporter_target` impede denunciar o mesmo alvo duas vezes, mesmo depois de a situação mudar (novo motivo, conteúdo reincidente).
- O denunciante percebe a ocultação porque o conteúdo passa a dar 404 para ele, e o script `list` não mostra os `details`, então o motivo `outro` é decidido às cegas. Autor do post não consegue apagar um comentário oculto pela moderação (404).
- Não há notificação para ninguém: o autor só descobre "Em análise" ao abrir o app.

### Privacidade, menores e dados
- A **data de nascimento é autodeclarada**; um menor pode informar outra. **Consentimento parental (LGPD art. 14) e verificação real de idade são pendências** jurídicas e de produto, e precisam estar resolvidas antes de a Rede ter usuários reais (ADR 0005). Termos de uso, política de privacidade e canal de contato para pedido de remoção também faltam.
- A proteção do menor depende de duas camadas: a invariante gravada por `PATCH /me` (menor ⇒ perfil privado, sem foto e sem seguimentos) e a regra de leitura que exige que o seguidor ainda participe. `visible_posts` **não** olha se o próprio autor é menor restrito nem se tem `username`: um post de adulto sem `username` continua público por id, com `author.username` nulo. Qualquer caminho novo que deixe um menor com perfil não privado quebra a proteção; não há defesa em profundidade na leitura.
- Corridas raras deixam linha órfã sem conceder acesso: um `follow` de alguém que virou menor no meio do pedido, ou uma foto de perfil em quem virou menor logo depois de defini-la (a leitura exige `can_participate`, e a limpeza ocorre na próxima gravação).
- `GET /profiles/{username}` não tem limite de chamadas: dá para varrer `usernames` (as respostas são o mesmo 404 para perfil privado e inexistente).
- Num perfil `followers`, contadores e cabeçalho são visíveis a estranhos; é o necessário para pedir para seguir.
- `GET /follow-requests` devolve no máximo 100 pedidos, sem cursor.
- `comment_count` do post é um contador global: inclui comentários de bloqueados e respostas ocultas, e não conta o "Comentário removido" exibido; o número pode diferir da lista que o visitante vê.
- Responder a uma resposta cujo topo foi **ocultado ou é de bloqueado** dá 422, e responder sob topo **apagado** é aceito: a diferença permite distinguir "removido por apagar" de "removido por moderação ou bloqueio". A tela ainda oferece "Responder" sob qualquer "removido", e o servidor recusa nos casos de moderação e bloqueio.
- "Salvo fantasma": o marcador de apoio ou de salvo num post que ficou invisível (oculto, privado, bloqueado) não pode ser desfeito (DELETE dá 404) enquanto o post estiver invisível; volta a funcionar se ele reaparecer.
- `POST /posts` não é idempotente: se a resposta se perde, tentar de novo pode publicar duas vezes (o teto de 30 por dia e o limite por IP contêm o dano). Os 409 de salvar na matéria e do anexo são reconhecidos no app pelo texto da mensagem, que é frágil.
- Na tela do perfil, o `RestrictedBanner` (`ProfileHead.tsx`) substitui o botão de seguir de quem não participa. Quem já segue alguém e ficou sem `username` (o `PATCH /me` aceita `username: null`) deixa de ver "Seguindo" e "Pedido enviado" e **não consegue deixar de seguir ou cancelar o pedido pela tela**, e o vínculo continua gravado como `accepted` no servidor; ele só some das listas e contagens dos outros enquanto a pessoa não tiver `username`.
- A conquista recusa corpo (o servidor o monta), mas aceita, além do tipo, um título livre e anexos.
- A foto de perfil pode ser um arquivo que também é anexo de um post: `PUT /me/avatar` não checa uso, e a foto é legível por quem vê o perfil, ignorando a audiência do post. É um arquivo do próprio usuário.

### Arquivos
- **Arquivos enviados antes da limpeza de metadados mantêm EXIF/GPS**, e **PDF não é limpo** (autor, produtor e datas continuam no arquivo). No dev há só dados de teste; antes de produção é preciso rodar uma limpeza ou aceitar o risco.
- A limpeza usa lista de permissão em Python puro: descarta tudo depois do fim da imagem (miniaturas, MPF, gain map), transforma APNG em PNG estático, mantém miniatura JFIF embutida e copia quadros de WebP animado inteiros (sub-blocos aninhados num quadro não são filtrados). **Perde a tag de orientação** do EXIF: uma foto de câmera que dependia dela pode aparecer girada; o app confia no seletor do Expo devolver pixels orientados, o que **não foi verificado**, e na web o arquivo original é enviado como está. A limpeza roda no laço de eventos (cerca de 0,2 s num arquivo hostil de 10 MiB).
- **Arquivos órfãos não têm varredura:** upload sem uso (cancelar a tela por gesto do sistema, falha de rede, bytes que sobram quando `delete` falha depois do commit) continua no storage. O teto de **20 arquivos não usados por usuário** (429, ADR 0006) impede o abuso e pode travar quem acumula órfãos; o app só os libera quando o usuário remove o anexo ou cancela o rascunho por dentro da tela. Posts apagados logicamente **mantêm os arquivos** no storage e continuam contando como "em uso".
- A compensação da cópia de anexos pode deixar bytes órfãos: não é blindada contra cancelamento da requisição, e um commit ambíguo (conexão cai depois do COMMIT chegar) poderia apagar bytes de linhas já gravadas. Falta uma varredura que reconcilie `files` com o storage. Qualquer erro de integridade na cópia vira "este post já está nesta matéria", e a cópia lê o arquivo inteiro em memória (até 10 MiB por anexo).
- **Armadilha estrutural:** a chave `post_attachments.file_id` é `ON DELETE CASCADE` (e `materials.file_id` e `users.avatar_file_id` são `SET NULL`). O que impede perder anexo, material ou foto em silêncio é a trava `FOR UPDATE` do arquivo mais a checagem de uso em **todo** código que referencia `files.id`. Um caminho novo sem a trava reintroduz a perda, e `delete_material` (Fase 2) ainda apaga o arquivo sem checar uso: se o mesmo arquivo for a foto de perfil, a foto é zerada. Considerar `ON DELETE RESTRICT` numa migration futura.
- Sem `S3Storage` nem teto de corpo no proxy reverso, não há deploy com imagens de usuário (ADR 0003).

### Busca e desempenho
- A normalização do Python (NFKD sem marcas combinantes + `casefold`) e a do `unaccent` do Postgres divergem em `ø`, `ł`, `đ`, `æ` e `ß`: o `users.search_text` preenchido pela migration (SQL) e o gravado depois (Python) podem não casar para quem tem esses caracteres, e a busca não os acha como letra base. Recalcular o `search_text` em Python antes de ter usuários reais com esses nomes.
- Só `posts.search_text` tem índice (`pg_trgm`); usuários, matérias, assuntos e questões usam `unaccent(lower())` sem índice e vão precisar de uma função imutável e índice quando crescerem. O texto do post não colapsa espaços e quebras de linha ("a b" não acha "a\nb").
- O limite de 30 buscas por minuto por IP é gasto por qualquer troca de filtro; a aba "Matérias" faz duas chamadas. A busca no app tem debounce de 400 ms.
- O "Para você" lê até 200 posts completos por requisição e recalcula o ranking a cada página, então uma página pode repetir ou pular posts em relação à anterior. `GET /feed` não tem limite próprio de chamadas. Cada imagem de uma tela pede um link a `GET /files/{id}/link`, também sem limite; o app só os pede para anexos visíveis.
- Uma corrida entre ler o post e montar a resposta (post apagado ou ocultado no meio) pode devolver 500 em vez de 404 na criação e no detalhe do post.
- O limitador por IP e em memória (ADR 0001) não vale com mais de uma instância.

### Banco e testes
- `alembic check` não compara `CHECK constraints`: `ck_materials_source_position` só é conferida por `tests/test_schema_fase4.py`. O `conftest.py` recria o schema `public` do banco de teste sem guarda de nome.
- A migration `94a9593a831a` (`materials.source_position`, `ck_materials_source_position` e o índice único `uq_materials_post_per_subject` com a posição) é aditiva; os materiais salvos antes dela recebem posição 0. O `downgrade` volta ao índice antigo e **falha sem apagar dados** se algum post foi salvo com mais de um anexo na mesma matéria (duplicatas); quem precisar descer decide antes o que fazer com esses materiais.
- O que **não foi verificado** em aparelho real: seletor de arquivo e de imagem, folha de compartilhamento do sistema, desempenho com muitos posts, concorrência real em produção e o limitador em mais de uma instância.
- Por decisão de produto ficaram fora da Fase 4: comunidades (busca, post por comunidade, perfil com comunidades, "Seguindo" com comunidades), edição de post, apoio em comentário, menção, mensagem direta, hashtag e notificações. Entram na Fase 5 ou depois.
