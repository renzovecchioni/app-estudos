# Renzotheus (mobile)

App de estudos em React Native + Expo (SDK 58, Expo Router, TypeScript). Telas: login e cadastro, onboarding (disciplina, prova e minutos por dia), **Hoje**, sessão de questões, **Praticar**, **Erros** (caderno) e **Você**.

## Rodar

1. Suba a API (veja o `CLAUDE.md` da raiz) em `http://localhost:8000`.
2. `npm install`
3. `npx expo start`
   - `w` abre a web. Lá os tokens ficam só em memória: recarregar a página desloga.
   - No celular, abra com o Expo Go (o bloqueio de apps fica fora da v1, então não precisa de development build). Use o IP da sua máquina, não `localhost`.

## API

`EXPO_PUBLIC_API_URL` define o endereço da API (padrão `http://localhost:8000`).

```bash
EXPO_PUBLIC_API_URL=http://192.168.0.10:8000 npx expo start
```

## Testes

```bash
npx jest            # componentes, telas e cliente da API
npx tsc --noEmit    # tipos
```

Se o Metro foi iniciado com `CI=1` ele não observa arquivos e serve código antigo; reinicie sem `CI=1` (ou com `--clear`).

## Estrutura

- `src/app/`: rotas (Expo Router). `(auth)`, `(tabs)`, `onboarding`, `sessao`, `praticar/[subjectId]`, `erros/[id]`.
- `src/api/`: cliente HTTP com renovação de token, sessão, tipos e hooks do React Query.
- `src/ui/`: componentes-base e tokens de design.
- `src/session/`, `src/lib/`: lógica pura (fila da sessão, datas, acerto por disciplina).
