**Uma plataforma de estudos que usa os erros de hoje para planejar a revisão de amanhã.**

O Renzotheus é um projeto de aplicativo para estudantes e professores, com foco inicial no Brasil. A proposta é reunir materiais de aula, prática de questões e acompanhamento da turma em um só lugar. Para o estudante, a pergunta central é simples. **Tenho 20 minutos para estudar. O que vale a pena revisar agora?**

> **Em planejamento** · Renzotheus é o nome provisório. Este README descreve a experiência planejada e uma proposta de arquitetura para a primeira versão.

## Do erro à próxima revisão

Ana tem prova de Probabilidade na sexta-feira. Ela envia um PDF da aula, escolhe cinco questões e acerta três. Nas outras duas, troca **P(A ∣ B)** por **P(B ∣ A)**.

O caderno de erros guarda as tentativas e aponta o trecho da aula sobre probabilidade condicional. Ana pode consultar a resposta curta ou abrir a resolução passo a passo. Antes de tentar de novo, ela se pergunta *“Qual evento eu já sei que ocorreu?”*

No dia seguinte, a tela **Hoje** distribui os 20 minutos disponíveis.

| Tempo | Atividade | Objetivo |
| --- | --- | --- |
| 5 min | Rever a tentativa e o trecho da aula | Identificar por que o denominador mudou |
| 10 min | Resolver questões inéditas sem dicas | Aplicar o conceito em outro contexto |
| 5 min | Conferir a correção e ajustar o plano | Decidir se o assunto precisa de outra revisão |

A hipótese do projeto é que **ligar cada erro à explicação original e a uma nova tentativa** ajuda o aluno a resolver problemas semelhantes por conta própria.

## Primeira versão proposta

- [ ] Cadastrar disciplina, data da prova e tempo disponível.
- [ ] Iniciar uma sessão pelo banco de questões ou por um PDF da aula.
- [ ] Registrar a resposta, o uso de dicas e o assunto de cada questão.
- [ ] Associar a tentativa à correção e, quando disponível, à página do material de origem.
- [ ] Agendar uma revisão com outra questão sobre a mesma dificuldade.
- [ ] Mostrar a evolução por assunto, separando acertos com e sem ajuda.

**Critério de conclusão do primeiro fluxo** — o estudante consegue sair da primeira sessão, voltar em outro dia e resolver uma questão inédita sobre um erro anterior. O histórico permite comparar as duas tentativas.

## Assistente pessoal

O estudante poderá escolher entre uma resposta direta, uma explicação detalhada e uma sequência de pistas. Também poderá enviar uma foto da própria resolução para discutir a etapa em que surgiu a dúvida.

A personalização proposta combina três fontes de contexto.

| Fonte | Como o assistente poderá usá-la |
| --- | --- |
| Preferências e conversas | Retomar uma dúvida e ajustar o nível de detalhe da explicação |
| Tentativas e revisões | Priorizar dificuldades recorrentes e reconhecer quando o aluno já consegue avançar |
| Materiais autorizados | Localizar trechos de PDFs e transcrições de aulas, indicando a origem da explicação |

O aluno poderá consultar e apagar conversas, corrigir preferências e desativar a memória entre sessões. Uma gravação autorizada poderá virar uma transcrição revisável antes da geração de resumos, flashcards ou simulados.

## Rede social e comunidades

### Para quem estuda

Ao encerrar uma sessão, o aluno poderá publicar uma foto, a sequência de dias de estudo (*streak*), a evolução dos acertos ou uma comparação entre a rotina planejada e a realizada na semana ou no mês. Cada publicação terá uma prévia e um seletor de público. Amigos poderão comentar, combinar uma sessão juntos e adaptar uma cópia do plano à própria rotina.

### Para quem ensina

O professor poderá criar uma turma por convite, compartilhar materiais e programar desafios usando uma instrução como esta.

> De segunda a sexta, publique três questões às 8h com base nos slides da turma. Comece por probabilidade condicional e inclua uma resolução comentada para cada questão.

O professor poderá revisar a prévia, exigir aprovação antes de cada envio ou pausar a programação. O painel mostrará a participação, o ranking por acertos na primeira tentativa e os assuntos com menor aproveitamento.

Por exemplo, se 18 de 24 alunos acertarem uma questão sobre eventos independentes e apenas 9 acertarem a de probabilidade condicional, o professor poderá retomar o segundo tema e propor outro desafio para verificar a evolução.

**Privacidade por padrão** — a participação no ranking compartilhado será opcional. Conversas pessoais, gravações e o caderno de erros ficarão fora do painel da turma.

## Arquitetura proposta

A ideia é usar um modelo de linguagem compartilhado e montar o contexto de cada solicitação com os dados autorizados do estudante. A busca semântica recupera trechos relevantes dos materiais para fundamentar a resposta, técnica conhecida como *Retrieval-Augmented Generation* (RAG).

```mermaid
flowchart TD
    App["Aplicativo · React Native e Expo"] --> API["API · Python e FastAPI"]
    API --> Auth["Autenticação e permissões"]
    API --> DB["PostgreSQL · perfis, conversas e tentativas"]
    API --> Files["Armazenamento privado · PDFs, fotos e áudios"]
    Files --> Worker["Extração de texto e transcrição"]
    Worker --> Index["pgvector · trechos e embeddings"]
    API --> Context["Seleção do contexto autorizado"]
    DB --> Context
    Index --> Context
    Context --> Model["Modelo de linguagem"]
    Model --> Reply["Explicação com referências"]
```

O backend usa PostgreSQL próprio e autenticação própria, sem Supabase. A primeira versão da IA monta o contexto direto, sem a busca semântica do diagrama (`pgvector` não é usado). O backend calculará os indicadores de desempenho a partir das tentativas registradas. A IA poderá usar esses indicadores para sugerir atividades e explicar a recomendação.

## Rodando a IA em desenvolvimento

Além da API, a IA precisa do worker (`.venv/bin/python -m estudos.worker`, em `apps/api`) e de `ANTHROPIC_API_KEY`, ou de `AI_PROVIDER=echo` para testar sem IA real. Passo a passo em [`docs/ia-operacao.md`](docs/ia-operacao.md). Ainda não foi testada com chave real nem em aparelho.

## Como avaliar o produto

| Pergunta | Indicador proposto |
| --- | --- |
| O aluno consegue começar? | Percentual de novos usuários que concluem a primeira sessão |
| Ele volta para revisar? | Percentual dos que concluíram a primeira sessão e fizeram uma revisão em até sete dias |
| Ele consegue aplicar o que aprendeu? | Taxa de acerto na primeira tentativa, sem dicas, em questões inéditas sobre assuntos com erros anteriores |

## Acesso planejado

A proposta é manter gratuitos o banco básico de questões, a correção e o caderno de erros. Recursos de IA com maior custo, como análise de fotos e geração de listas personalizadas, poderão ter limites de uso e planos pagos. Preços e cotas ainda estão em aberto.

## Pendências de conteúdo

- [ ] **Obter questões originais.** O banco atual usa apenas questões autorais e questões baseadas em provas de vestibulares, reescritas e com a origem registrada. Ainda falta pedir autorização às bancas para usar as questões originais. Quando ela sair, as questões baseadas devem ser substituídas ou mantidas conforme o que cada licença permitir.
