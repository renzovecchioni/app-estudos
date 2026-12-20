# Interface mobile v1: design

Data: 2026-12-20 · Status: **aguardando aprovação**

Legenda: **[Você]** = decidido pelo Renzo na conversa. **[Minha escolha]** = proposta do Claude, com motivo; pode ser trocada.

## Intenção

Dar ao estudante a tela que responde a pergunta central do produto: "tenho 20 minutos, o que vale a pena revisar agora?". A interface deve fazer o ciclo erro → tentativa → revisão parecer um jogo leve, não uma tarefa. Público: 12 a 25 anos, Brasil, pt-BR. **[Você]** a referência visual é o shot "Aced – Exam Prep Quiz App" (Dribbble), enviado como 5 imagens. **[Minha escolha]** usamos a estrutura e o clima dela, com identidade própria (nome Renzotheus, textos e ícones nossos), sem copiar marca nem textos.

## Objetivos

- App React Native + Expo (TypeScript, Expo Router) rodando no Expo Go (iOS/Android) e no navegador (Expo web, só para pré-visualizar). **[Você]** construir direto no Expo, com dados reais da API, sem protótipo HTML.
- Fluxo completo da v1, usando só o que a API já oferece (mais as lacunas listadas abaixo): cadastro/login → escolher disciplina, prova e minutos → **Hoje** → sessão de questões com correção → caderno de erros → desempenho.
- Experimentar sem preencher perfil completo (princípio do produto): só e-mail e senha; data de nascimento opcional.

## Fora do escopo (não-objetivos)

Batalha, ranking, ligas, simulado com mapa de questões, folha de respostas, app do professor, redes sociais, IA, gravação de aulas, bloqueio de apps/notificações, modo escuro, push notifications, publicação nas lojas.

## Anti-objetivos (seria fracasso mesmo que "funcione")

- Mostrar gabarito ou solução antes de o aluno tentar (a API já protege; a UI não pode contornar).
- Streak, ranking ou lembretes ligados por padrão (princípio: são opt-in).
- Telas que dependem só de cor para dizer certo/errado.
- Botão "Ver passo a passo" abrindo uma tela vazia (hoje as 120 questões não têm passo a passo).

## Restrições

- Backend em `apps/api`; autenticação por JWT de acesso (15 min) + refresh token rotativo com detecção de reuso: o cliente precisa guardar os tokens em armazenamento seguro, renovar ao receber 401 e, se o refresh falhar, voltar ao login. Nunca reenviar um refresh token já usado (derruba todas as sessões).
- `GET /questions` só lista por assunto e não devolve gabarito. A resposta correta e a solução curta vêm na resposta de `POST /attempts`; o passo a passo vem de `GET /questions/{id}/solution` (403 antes da primeira tentativa; `step_solution` pode ser `null`).
- Conteúdo atual: 25 disciplinas, 119 assuntos, quase 1 questão por assunto, sem soluções.

## Abordagens consideradas

| | Abordagem | Custo/risco |
|---|---|---|
| A | Protótipos em HTML antes do app | Aprovação visual rápida, mas as telas são refeitas em React Native |
| **B** | **Direto no Expo, tokens e componentes-base primeiro, depois telas com dados reais** | **Escolhida [Você].** Um só artefato; exige backend pequeno ajustado (abaixo) |
| C | Só guia de estilo escrito | Não valida nada no aparelho |

## Linguagem visual

Valores estimados a partir das imagens; **[Minha escolha]** os hex exatos, a serem conferidos no aparelho (contraste mínimo AA: texto escuro sobre pastel já passa; verificar o azul de links).

- **Cores:** fundo branco; superfície neutra `#F4F3EE`; tinta/botão primário `#111111`; pastéis de cartão azul `#BFD4FF`, amarelo `#FFE27A`, menta `#B9EBD3`, rosa `#FFC7D6`, lilás `#D9CCFF`, pêssego `#FFD9B8`; azul de links e destaques `#2B3FBF`; certo `#1F8F5F` sobre `#C9F0DC`; errado `#C0392B` sobre `#FFD6DC`.
- **Cor por disciplina:** a disciplina recebe um pastel da lista pelo nome (hash estável), para a cor não mudar entre sessões.
- **Forma:** cartões com raio ~24, botões em pílula pretos de altura mínima 52, alvos de toque ≥ 44, linhas de alternativa com raio ~16 e a letra num círculo.
- **Tipografia:** sem serifa, grotesca e pesada nos números e títulos. **[Minha escolha]** Bricolage Grotesque (títulos e números) + Inter (texto), via `@expo-google-fonts`; números enormes (48–72) só no cartão de contagem regressiva. Respeitar o tamanho de fonte do sistema.
- **Estado nunca só por cor:** certo/errado sempre com ícone e palavra ("Certo", "Errado").
- **Textos em pt-BR**, tom direto e amigável, sem gíria datada.

## Navegação e telas

Abas inferiores **[Minha escolha]**: **Hoje · Praticar · Erros · Você**. Fora das abas: login/cadastro, onboarding, sessão de questões.

1. **Entrar / Criar conta.** E-mail e senha (mín. 8). Data de nascimento opcional (a regra de menores de idade ainda é decisão em aberto do produto).
2. **Onboarding (1 passo):** escolher disciplina do catálogo, data da prova (opcional) e minutos por dia (padrão 20, mín. 5). Usa `GET /subjects`, `PUT /enrollments/{subject_id}`.
3. **Hoje.** Cartão azul: dias para a prova (`days_to_exam`) e botão "Começar". Cartão amarelo: divisão de minutos revisão/novas/correção (`minutes`) com bolinhas de progresso. Lista dos itens de revisão, novas e correção. Link "Redistribuir" (`POST /today/redistribute`). Sem prova cadastrada: o cartão pede a data em vez de mostrar contagem. Vários cursos matriculados: seletor de disciplina (`subject_id`).
4. **Sessão de questões.** Cabeçalho com X, assunto, progresso. Enunciado, alternativas. Ao responder (`POST /attempts`): cartão verde "Certo" ou rosa "Errado" com a resposta correta e a solução curta, "Ver passo a passo" **apenas se** `step_solution` existir, botão "Próxima". **[Minha escolha]** sem botão de dica na v1: não existe conteúdo de dica e a solução não pode ser vista antes de tentar, então `hint_used` vai sempre `false` até as dicas existirem. Tempo medido localmente e enviado em `seconds`. A ordem de "Começar" é revisão → novas → correção; um item de revisão sem `question_id` (todas as questões do assunto já vistas) aparece como concluído, sem abrir sessão.
5. **Praticar.** Grade de cartões coloridos por disciplina com anel de acertos; ao abrir, lista de assuntos e botão para praticar. Anel vazio (sem tentativas) em vez de 0%.
6. **Erros (caderno).** Lista de erros (`GET /mistakes`), filtro "não confirmados". Detalhe: enunciado da questão, sua resposta, solução, campo de anotação e "Confirmar que errei" (`POST /mistakes/{id}/confirm`).
7. **Você.** Acerto por assunto (`GET /stats/topics`), taxa de acerto sem dica em questões inéditas de assuntos antes errados (`GET /stats/first-try-rate`, `null` = "ainda sem dados"), minutos diários, sair. Streak e lembretes aparecem aqui como interruptores desligados (só a interface; a função fica para depois).

## Ajustes necessários no backend (pequenos, feitos junto)

1. `GET /questions/{id}`: as listas do Hoje trazem só `question_id`; a sessão precisa buscar a questão. Mesmo filtro de visibilidade, sem gabarito.
2. `GET /stats/topics` passa a devolver também `subject_id` (para o anel por disciplina e para agrupar assuntos).
3. Praticar precisa saber quais disciplinas o usuário já matriculou: já existe `GET /enrollments`, nada a fazer.

## Arquitetura do app **[Minha escolha]**

- Pasta `apps/mobile`, Expo SDK atual, Expo Router (rotas por arquivo), TypeScript estrito.
- `src/api/`: cliente HTTP único com tipos escritos à mão a partir dos schemas, renovação de token com fila (uma só chamada de refresh por vez).
- Estado do servidor com TanStack Query; estado local mínimo (sessão de questões) com hooks. Tokens em `expo-secure-store` (na web, em memória).
- `src/ui/`: tokens (cores, espaços, tipografia) e componentes-base (Cartão, Botão, Linha de alternativa, Anel de progresso via `react-native-svg`, Chip, Cabeçalho). Telas só compõem componentes.
- URL da API por variável `EXPO_PUBLIC_API_URL` (no celular, o IP da máquina na rede local; CORS liberado só para o dev web).
- Testes: Jest + jest-expo para lógica (cliente de API/refresh, divisão de minutos, hash de cor) e componentes-base; telas conferidas à mão no Expo Go e na web.

## Ordem de construção

1. Projeto Expo, tokens, fontes, componentes-base.
2. Cliente de API, login/cadastro, guarda de rotas.
3. Onboarding + backend (`GET /questions/{id}`, `subject_id` nas stats).
4. Sessão de questões com correção.
5. Hoje.
6. Praticar.
7. Erros.
8. Você.
9. Revisão de acessibilidade, estados vazios/erro/carregando, README do app.

## Deixado para quem constrói

Ícones exatos (conjunto livre, ex.: lucide), microanimações, textos de estados vazios, tratamento de rede offline (v1: mensagem de erro com "tentar de novo"), layout em tablet/web (só precisa não quebrar).
