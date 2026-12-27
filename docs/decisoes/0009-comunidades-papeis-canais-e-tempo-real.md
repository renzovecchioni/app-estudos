# 0009 — Comunidades: papéis, canais, mensagens e tempo real

**Status:** aceita (2026-12-24), implementada na Fase 5; moderação humana, consentimento parental, verificação de idade e retenção de mensagens pendentes

## Contexto
A Fase 5 abre a aba Comunidades: comunidades públicas e privadas, membros com papel, convites, canais públicos e privados, mensagens com anexo, questão, resposta, menção e reação, atualização ao vivo e o vínculo com a Rede (post em comunidade, busca). O público tem de 12 a 25 anos (ADR 0005), e conversa entre pessoas é o recurso de maior risco até aqui. Por isso a regra de quem lê o quê fica no servidor, em um lugar só, e este ADR registra as definições, as decisões (com o custo de cada uma, se estiver errada), os limites conhecidos e o que não foi verificado.

Código: `apps/api/src/estudos/modules/communities/` (`policy` regras puras, `visibility` SQL, `service`, `members`, `invitations`, `channels`, `messages`, `reactions`, `library`, `events`, `ws`), `core/realtime.py`, `modules/moderation`; no app, `src/app/(tabs)/comunidades/`, `src/features/comunidades/`, `src/api/communities.ts` e `src/api/realtime.ts`. O transporte ao vivo está no ADR 0002.

## Definições

**Pode participar** e **menor restrito** são os do ADR 0008: adulto com data de nascimento e `username`; menor de 18 ou sem data.

### Comunidade
- `name` de 3 a 60, `description` até 500, `category` (`enem`, `vestibular`, `concurso`, `faculdade`, `escola`, `idiomas`, `tecnologia`, `outro`), imagem opcional (PNG, JPEG ou WebP).
- `visibility` é `public` ou `private` e **não muda depois de criada**. `join_policy` é `open` ou `approval` na pública e sempre `invite` na privada.
- Quem não participa da Rede só cria comunidade privada. Toda comunidade nasce com o canal público `Geral`, e quem cria é `admin`.
- Apagar é lógico (`deleted_at`): some para todos, inclusive para quem apagou.
- "Grupo de estudos" é só um atalho do app que cria uma comunidade privada; não é outra entidade.

### Papéis
| Papel | Pode |
| --- | --- |
| `member` | ler, escrever, reagir, denunciar, salvar, sair |
| `moderator` | o do member, e criar canal, editar os que lê, pôr e tirar gente de canal privado que lê, convidar, responder pedidos, ver banidos, apagar mensagem de canal que lê, remover e banir **members** |
| `admin` | o do moderator (e lê todos os canais), e mudar papéis, remover e banir qualquer papel, desbanir, editar a comunidade, apagar canal e apagar a comunidade |

- O vínculo (`community_members.status`) é `active`, `pending` ou `banned`. **Só o papel de vínculo ativo vale** (`visibility.active_role`): a linha de um banido não dá poder.
- **Sempre há um admin ativo:** rebaixar, remover, banir ou sair sendo o último → 409. Ninguém muda o próprio papel. O banido recebe 404 até um admin desbanir.

### Quem vê, lê e escreve
- **Vê a comunidade:** ela não foi apagada **e** a pessoa é membro ativo, **ou** ela é pública e a pessoa participa da Rede e não está banida. Privada: só membro ativo. Menor restrito: só privada de que é membro ativo.
- **Lê o canal:** vê a comunidade, o canal não foi apagado **e** é público, ou a pessoa está nele, ou é admin ativo. Em comunidade pública, quem não é membro lê os canais públicos (prévia). O moderador fora de um canal privado não o lê.
- **Escreve e reage:** membro ativo que lê o canal e, em comunidade pública, participa da Rede. Quem perde o `username` continua membro, mas não escreve em pública.
- **Lê a mensagem:** lê o canal, ela não foi apagada **e** a pessoa é a autora, ou a mensagem não está oculta, não há bloqueio entre os dois em nenhum sentido e (comunidade privada **ou** autor maior de idade com data conhecida). A mensagem ilegível é **omitida**, sem marcador; a resposta a ela mostra `reply_to = {unavailable: true}`.
- Bloqueados não aparecem um para o outro na lista de membros nem se convidam. O bloqueio não protege da moderação: ela remove, bane e apaga mensagem de quem a bloqueou.
- A lista de membros mostra `id`, `username`, `display_name`, foto legível, papel e data de entrada. **Nenhuma rota de Comunidades devolve desempenho, histórico, sequência, e-mail, data de nascimento ou fuso.**

### Canais
- Até 20 por comunidade, com nome único entre os vivos (sem acento nem caixa). O último canal vivo não pode ser apagado.
- Tornar privado exige escolher quem fica; quem fecha o canal sempre fica. Ao reabrir, a lista é apagada, e fechar de novo começa do zero.

### Mensagens, menções e reações
- Corpo de até 2000 caracteres, até 4 anexos (PNG, JPEG, WebP ou PDF) e uma questão; pelo menos um dos três. A resposta é a uma mensagem legível do mesmo canal.
- A questão é só do **catálogo** e vai **sem gabarito**; quem recebe toca em "Resolver".
- `@username` (até 10) vira menção se a pessoa é membro que lê o canal. A API devolve `mentions_me`; **não há notificação**.
- Reações: `like`, `heart`, `laugh`, `party`, `think`, `check`, uma de cada por pessoa e mensagem. A resposta traz a contagem e as da própria pessoa, nunca quem reagiu.
- Não há edição. Apagar é lógico: a própria mensagem perde o corpo; a apagada pela moderação guarda `deleted_by` e o corpo, como prova.
- Texto é sempre texto puro, sem HTML, markdown ou link clicável.

### Convites e entrada
- Moderador ou admin convida por `username` exato. Alvo inexistente, bloqueado, já membro, banido ou menor restrito em pública → o mesmo 404. Há um convite pendente por (comunidade, pessoa) e até 100 por comunidade, contando só os de quem ainda é moderador ou admin ativo.
- Quem pode convidar vê os convites pendentes da comunidade (`GET /communities/{id}/invitations`, 20 por página, do mais novo ao mais antigo), inclusive os que hoje ninguém poderia aceitar. Cancela o convite quem o fez ou um admin (`DELETE /invitations/{id}`); `can_revoke` diz à tela em quais mostrar "Revogar".
- O aceite é sempre explícito. O convite só vale enquanto quem convidou é moderador ou admin ativo e não há bloqueio entre os dois; entrar por qualquer caminho encerra o convite pendente.
- Pedidos de entrada: até 200 sem resposta por comunidade e 50 por pessoa.

### Menor restrito
- Só vê comunidade **privada**, em que entra **por convite** ou que ele mesmo cria. Nunca descobre, pede nem entra em pública. Envia texto, PDF, reação, resposta e questão do catálogo; **não envia imagem** nem define imagem de comunidade. Pode convidar nas privadas que modera, inclusive adultos.
- **Quem vira menor restrito** (`PATCH /me` com data de menor ou apagada) sai, na mesma transação, de todas as públicas, e pedidos e convites delas são encerrados. Se era o último admin, assume o adulto ativo mais antigo, com `moderator` antes de `member`; sem ninguém, a comunidade é apagada. As mensagens antigas dele em pública somem para os outros, porque a idade do autor é conferida na leitura. Nas privadas nada muda. O banimento permanece.

### Denúncia
- `message` é alvo de denúncia: 3 denunciantes distintos ocultam a mensagem, e o autor continua a vê-la "Em análise". O operador usa `scripts/reports.py`. O resto da regra é a do ADR 0008.

### Salvar na matéria
- Quem lê a mensagem pode copiá-la: cada anexo vira um material com **bytes próprios**; sem anexo, vira nota com o texto e o enunciado da questão, sem gabarito. Grava `origin="message"`, `source_message_id` e `source_label="@autor · #canal"`. Uma vez por (pessoa, mensagem, matéria) → 409. Perder o acesso depois não apaga a cópia.

### Rede
- `community_id` no post é **rótulo e atalho, não audiência**: só comunidade pública de que o autor é membro ativo. O selo some se a comunidade for apagada ou se o autor for **banido** dela, e volta se ele for desbanido.
- "Seguindo" inclui posts das comunidades públicas de que a pessoa é membro ativo, e "Para você" soma +3 a eles, menos os de autor banido da comunidade, sempre passando por `visible_posts`. O banimento não muda a audiência: quem já podia ler o post continua podendo.
- `GET /search?type=communities` procura só públicas de que a pessoa não foi banida, pelo nome, 10 itens. `GET /communities?scope=discover` lista as públicas de que a pessoa não é membro nem foi banida.

### Limites de abuso
- Por IP e em memória (ADR 0001), por 60 s: `community` 5, `join` 20 (entrar e responder pedidos), `invite` 20, `message` 30, `reaction` 60. Salvar mensagem divide o balde `save_post` (30) com os posts.
- Por pessoa: 10 comunidades criadas, 50 participações ativas (409) e 500 mensagens em 24 h (429).

## Decisões

### Estruturais
- **Uma regra de leitura em duas formas:** função pura em `policy.py` e predicado SQL em `visibility.py` (`visible_communities`, `readable_channels`, `readable_messages`), com testes de paridade no produto cartesiano (`test_community_visibility_parity.py`, `test_channel_visibility_parity.py`, `test_message_parity.py`). Toda rota passa por elas, e uma rota nova entra nas matrizes `tests/community_routes.py`, `channel_routes.py` ou `message_routes.py`.
- **404, nunca 403,** para o que não se pode ver, com a mesma mensagem de um id inexistente. 403 só quando o recurso é visível e falta papel ou participação.
- **O WebSocket só carrega ids.** O app relê pela API, onde a permissão é conferida; além disso, o servidor reconfere a leitura a cada entrega. Um erro no transporte não vaza conteúdo.
- **`pg_notify` na transação da escrita:** o aviso só existe depois do commit e nunca num rollback.
- **Visibilidade imutável:** tornar pública uma comunidade privada exporia os menores que já estão nela.
- **Escrita relê a permissão depois das travas**, com uma ordem única de travas documentada no topo de `members.py`. Quem foi rebaixado ou banido enquanto esperava não age mais.
- **Arquivo de mensagem é legível por quem lê a mensagem** (`_READ_GRANTS`) e conta em `in_use()`. A chave `message_attachments.file_id` **não tem `CASCADE`**: um caminho sem trava vira erro, e não perda silenciosa (ADR 0003).
- **Uma só cópia de anexos** (`materials/copy.py`) serve posts e mensagens.

### Interpretações tomadas durante a implementação
| Decisão | Por quê | Se estiver errada |
| --- | --- | --- |
| A FK de `message_attachments.file_id` é conferida no **fim da transação** (`DEFERRABLE INITIALLY DEFERRED`) | com checagem imediata, apagar um usuário falhava no meio da cascata | o erro de arquivo em uso aparece no commit, não no comando; a defesa principal continua sendo a trava com `in_use()` |
| O `downgrade` converte material de origem `message` em `own` e **recusa** se houver denúncia de mensagem | não apagar dado de tabela antiga | não dá para descer a migration depois da primeira denúncia de mensagem |
| Admin remove e bane outro admin | já podia rebaixá-lo antes; não há poder novo | muda uma linha em `policy.can_remove_member` e o teste |
| Só admin edita os dados da comunidade | é o que as definições e a API dizem | moderador precisa pedir a um admin |
| A lista de membros traz a data de entrada (`joined_at`) | é dado do próprio vínculo | remover um campo |
| Sair, ser removido ou banido também tira dos canais privados | voltar não pode devolver acesso antigo | quem volta precisa ser posto de novo em cada canal privado |
| Moderação apaga mensagem lendo só o **canal**, não a mensagem | senão bastaria bloquear os moderadores para escapar deles | o moderador apaga algo que não lê (a resposta não revela nada) |
| O autor que apaga a própria mensagem **oculta** não limpa o corpo | não destruir a prova de uma denúncia | o texto fica no banco sem o autor saber; pesa na política de retenção |
| Mensagem apagada enquanto a terceira denúncia espera a trava não é marcada como oculta | o apagamento vence | uma denúncia fica registrada sem ocultação de algo já apagado |
| Reagir exige poder escrever; **desfazer** exige só ler | ex-membro pode limpar a própria reação | um 200 inofensivo a mais |
| Reação avisa com `events.changed` | o efeito no app é o mesmo da mensagem nova | uma linha por rota |
| Com anexos, texto e enunciado vão em **cada** material salvo; mensagem que só tinha questão retirada do catálogo → 404 | igual ao salvar post | texto repetido entre os materiais |
| O moderador vê todos os convites pendentes, mas só cancela os próprios; o admin cancela qualquer um | a regra de quem revoga já existia e não mudou | um moderador depende de um admin para cancelar o convite de outro |
| Convite de quem perdeu o papel **não conta** nos 100, mas continua pendente | um moderador hostil não pode travar a única entrada de uma privada | se ele recuperar o papel, os convites voltam a valer e a comunidade pode passar de 100 |
| O convite deixa perceber um menor: 404 em pública e 200 em privada para o mesmo `username` | decorre da regra "privada por convite" e do 404 uniforme | quem modera uma pública e uma privada pode inferir a restrição; só 20 convites por minuto por IP freiam |
| Descobrir e buscar comunidades é **vazio** para quem não participa da Rede | menor nunca descobre pública | adulto sem `username` não acha comunidades até escolher um |
| O leitor em lote do tempo real (`channel_readers`) é uma **segunda cópia** SQL da regra do canal | uma consulta por evento, seja qual for a audiência | uma condição nova só em `readable_channels` divergiria; mudou `can_read_channel`, estenda o teste de paridade |
| `/ws` sem limite de taxa | 5 conexões por usuário e 20 assinaturas por conexão já limitam o caso comum | um usuário autenticado gera carga repetindo `subscribe`; limitar antes do lançamento |
| O app trata 1001 e 1012 como "reconectar" | o servidor só está reiniciando | nenhum custo previsto |
| Reenviar mensagem não é idempotente; o app relê a primeira página antes de reenviar | a API não tem chave de idempotência | mensagem duplicada se o envio original ainda corre, ou se a pessoa edita e reenvia |
| O seletor de menção usa as listas que já existem (membros; ou canal e admins), até 200 pessoas, com aviso | não há rota de "quem lê este canal" | sugestão incompleta acima de 200; digitar o `@username` continua valendo |
| Criar comunidade e salvar mensagem respondem 200; denunciar responde 201 | literal do plano, e rota de denúncia já existente | só afeta cliente que compare o código exato; o app aceita qualquer 2xx |
| A suíte recusa banco cujo nome não termine em `_test` | uma execução com `TEST_DATABASE_URL` no banco de dev **apagou o banco `estudos`** em 24/12/2026 | quem usar outro nome precisa renomear o banco de teste |

## Limites conhecidos

### Resolver antes de abrir a usuários reais
- **Adulto pode convidar menor por `username`.** É a regra do ADR 0005 ("privada por convite") e o aceite é explícito, mas sem consentimento dos responsáveis (LGPD, art. 14) e sem verificação real de idade a exposição existe: numa privada, adulto e menor conversam sem filtro de idade. Exige decisão jurídica e de produto.
- **Ninguém está definido para moderar**, nem há painel ou prazo. Com conversa, o risco cresce: a ocultação por 3 denúncias é o único freio automático, e **três contas quaisquer** ocultam a mensagem de alguém (ADR 0008).
- **Sem política de retenção.** Mensagens apagadas pela moderação, ou pelo autor enquanto ocultas, guardam o corpo; comunidades e canais apagados guardam tudo; arquivos de mensagens apagadas continuam em uso. Faltam também termos de uso, política de privacidade e canal para pedidos de remoção.
- **O operador lê até 200 caracteres** de qualquer mensagem denunciada, inclusive de comunidade privada. Ele não vê anexos nem questão: a mensagem só com arquivo aparece como "(sem texto)" e é julgada às cegas.
- **`/ws` sem limite de taxa** e **pool de conexões compartilhado** com o REST: se a conferência de um evento não consegue conexão em 10 s, todos os assinantes daquele canal são fechados com 1011. Considerar pool próprio, nova tentativa e variação aleatória na espera do app.
- Requisitos de proxy, de S3 e de instância única: ADRs 0001, 0002 e 0003.

### Acesso e privacidade
- Quem foi banido de uma pública não a acha na busca nem em "Descobrir", mas o selo de um post público de outra pessoa ainda lhe mostra o nome dela.
- O selo de um post público mostra o nome da comunidade a um menor restrito. No app é só texto, sem toque.
- O nome de canal duplicado (409) e o limite de 20 canais deixam um moderador inferir que existe um canal privado que ele não lê.
- A regra de imagem do menor é conferida antes das travas: quem vira menor no mesmo instante pode enviar uma última imagem em comunidade privada.
- Reações de quem saiu, foi banido ou é bloqueado continuam na contagem.
- O tempo de resposta do 404 do convite difere entre nome inexistente e pessoa bloqueada ou banida.

### Convites e membros
- Convites ignorados de quem ainda modera ocupam as 100 vagas até alguém os revogar, um a um. Um convite antigo volta a valer se a pessoa for banida e depois desbanida, ou se quem convidou recuperar o papel.
- Pedidos e banidos mostram no máximo 100, sem paginação; a lista de um canal privado não é paginada e omite os admins que o leem sem estar nele.
- Quem perde o `username` não consegue cancelar um pedido pendente (404).
- A imagem de comunidade apagada fica "em uso" para sempre.

### Mensagens e tempo real
- **Não há** contagem de não lidas, edição, notificação push nem mensagem direta.
- O teto de 500 mensagens em 24 h conta sem trava: envios simultâneos podem passar um pouco, até o limite por IP.
- Cada evento faz os assinantes relerem a primeira página (30 mensagens). Serve para centenas por canal, não além disso.
- Reação, exclusão ou ocultação em mensagem **antiga**, fora da primeira página, só aparece numa releitura completa.
- Quem lia pela prévia e vira menor ou perde o `username` só recebe `revoked` no próximo evento do canal; nenhum evento chega antes disso.
- Uma conexão que morre calada ainda pode parecer "Ao vivo" por até cerca de 55 s: o app relê a primeira página a cada 45 s, com prazo de 10 s, e sem resposta solta a conexão e tenta de novo. Ao voltar ao primeiro plano, e na web quando o navegador avisa que a rede voltou, ele relê e reconecta na hora. No celular não há aviso de rede. Cada canal aberto custa uma leitura a cada 45 s, mesmo parado.
- Convites, comunidades e o detalhe são relidos quando a tela volta ao foco ou ao puxar; com a tela parada, nada novo aparece.
- Abrir pela Rede uma matéria ou a edição do perfil, ou por Você os salvos e pedidos da Rede, ainda pode deixar a aba de destino sem a tela inicial embaixo. O selo e a busca de comunidades usam `withAnchor` e não têm esse problema.
- Mensagem que falhou ao enviar fica só na tela e se perde ao sair do canal; em alguns caminhos, os arquivos dela ficam órfãos até a varredura (24 h, Fase 7). O texto "Não enviada" aparece mesmo quando o resultado é incerto.
- Corridas estreitas: uma releitura iniciada antes de bloquear alguém pode trazer as mensagens de volta até a próxima; um toque em reação durante a carga de página antiga pode terminar no estado oposto, e outro toque corrige.
- A busca de questão no canal também lista questões próprias, que a API recusa ao enviar.

### Dívida técnica
As revisões das Tasks 1 a 19 deixaram ajustes menores sem efeito conhecido na segurança: testes que conferem só o status ou têm margem de tempo curta, arquivos de teste grandes, docstrings imprecisas em `policy.py`, módulos do app acoplados à Rede (`listErrorMessage`, `useAttachments`), invalidações de cache incompletas e duas regras de normalização do nome (busca e descobrir). A lista completa está nas linhas `minor (deferred)` do registro da fase, em `.superpowers/sdd/2026-12-21-fase-5-comunidades/progress.md` (registro local, fora do git).

## O que foi e o que não foi verificado
- **Verificado:** as suítes automatizadas da API e do app, incluindo um `LISTEN/NOTIFY` real no Postgres e um teste curto num uvicorn real (assinar, enviar por REST, receber o evento). A migration `c41d8e7a5b92` subiu, desceu um passo e subiu de novo sobre uma cópia do backup anterior à fase, em banco descartável: contagens e conteúdo das tabelas antigas ficaram iguais e `alembic check` não apontou diferença. O `downgrade` **com dados da Fase 5** (material de mensagem, denúncia de mensagem) não foi exercitado. Descer também remove `posts.community_id`: os posts ficam, sem o rótulo.
- **Teste manual no navegador (24/12/2026):** dez cenários com cinco contas no Chromium, em banco descartável: criar e entrar, conversa ao vivo, canal privado, anexo e salvar na matéria, questão sem gabarito, menor restrito, remoção e banimento, denúncia por três pessoas, post com selo e queda de rede. **Nove passaram e um falhou em parte:** com a rede cortada, o canal seguia "Ao vivo" por mais de 100 s; a recuperação funcionou. O teste também achou a aba Comunidades presa numa comunidade aberta pelo selo da Rede e a tela da comunidade desatualizada ao voltar de um canal. Os três foram corrigidos depois, com testes automatizados; **o teste no navegador não foi repetido** com as correções.
- **Não exercitados nesse teste:** entrada por aprovação, papel de moderador, desbanir, apagar canal ou comunidade, imagem da comunidade, adulto enviando imagem e a mesma pessoa denunciando duas vezes. Os testes automatizados da API cobrem as regras, mas não o fluxo completo na tela.
- **Não verificado:** aparelho real iOS e Android; seletor nativo de arquivo e de imagem; teclado e rolagem invertida em aparelho; app em segundo plano; WebSocket atrás de proxy reverso; desempenho com muitas mensagens e muitos assinantes; concorrência entre instâncias do servidor; limitador em mais de uma instância.
