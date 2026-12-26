import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Share, StyleSheet } from "react-native";
import * as WebBrowser from "expo-web-browser";

import { ApiError, api } from "@/api/client";
import type { Me, PostOut, QuestionView } from "@/api/types";
import { AttachmentGallery } from "@/features/rede/AttachmentGallery";
import { AuthorLine } from "@/features/rede/AuthorLine";
import { PostCard } from "@/features/rede/PostCard";
import { QuestionBlock } from "@/features/rede/QuestionBlock";
import { RestrictedBanner } from "@/features/rede/RestrictedBanner";
import { SaveToSubjectSheet } from "@/features/rede/SaveToSubjectSheet";
import { messageTime, relativeTime } from "@/lib/date";
import { canShare, sharePost } from "@/lib/share";
import { Avatar } from "@/ui/Avatar";
import { Badge } from "@/ui/Badge";
import { FAB } from "@/ui/FAB";
import { darkColors } from "@/ui/theme";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({ useRouter: () => require("./helpers/render").router }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;
const openBrowser = WebBrowser.openBrowserAsync as jest.Mock;

// A imagem fica fora da árvore de acessibilidade: quem tem o rótulo é o botão que a envolve.
const HIDDEN = { includeHiddenElements: true };
const photo = (fileId: string) => screen.getByTestId(`gallery-image-${fileId}`, HIDDEN);

const author = { id: "u1", username: "ana", display_name: "Ana Souza", avatar_file_id: null };
const post = (over: Partial<PostOut> = {}): PostOut => ({
  id: "p1",
  author,
  kind: "text",
  title: "Probabilidade condicional",
  body: "Alguém me explica o denominador?",
  visibility: "public",
  audience: "public",
  subject: null,
  topic: null,
  attachments: [],
  question: null,
  achievement: null,
  support_count: 3,
  comment_count: 2,
  answer_count: 0,
  supported_by_me: false,
  saved_by_me: false,
  status: "visible",
  created_at: "2026-12-23T10:00:00Z",
  ...over,
});
const question = (over: Partial<QuestionView> = {}): QuestionView => ({
  statement: "Quanto é 2 + 2?",
  choices: ["3", "4", "5"],
  my_answer_index: null,
  correct_index: null,
  explanation: null,
  ...over,
});
const me = (over: Partial<Me> = {}): Me => ({
  id: "u1",
  email: "ana@x.com",
  birth_date: "2000-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "public",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
  ...over,
});

const calls = (method: string, prefix: string) =>
  apiMock.mock.calls.filter(([p, i]) => String(p).startsWith(prefix) && (i?.method ?? "GET") === method);

beforeEach(() => {
  apiMock.mockReset();
  openBrowser.mockReset();
  router.push.mockReset();
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/files/") && path.endsWith("/link")) {
      const id = path.split("/")[2];
      return { path: `/files/${id}/content?token=t`, expires_in: 300 };
    }
    throw new ApiError(404, "Nao encontrado");
  });
});

// --- Badge, FAB, tempo -----------------------------------------------------------------------

test("Badge mostra o texto e FAB tem rótulo acessível e chama onPress", async () => {
  const onPress = jest.fn();
  await renderScreen(
    <>
      <Badge label="Dúvida" />
      <FAB label="Nova publicação" onPress={onPress} />
    </>,
  );
  expect(screen.getByText("Dúvida")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Nova publicação" }));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("relativeTime: agora, minutos, horas, dias e depois a data", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  expect(relativeTime("2026-12-23T11:59:30Z", now)).toBe("agora");
  expect(relativeTime("2026-12-23T11:15:00Z", now)).toBe("há 45 min");
  expect(relativeTime("2026-12-23T09:00:00Z", now)).toBe("há 3 h");
  expect(relativeTime("2026-12-20T12:00:00Z", now)).toBe("há 3 d");
  expect(relativeTime("2026-11-01T12:00:00Z", now)).toMatch(/^\d{2}\/\d{2}\/2026$/);
  expect(relativeTime("2026-12-23T12:05:00Z", now)).toBe("agora"); // relógio do aparelho adiantado
});

// --- Avatar --------------------------------------------------------------------------------

test("Avatar sem foto mostra as iniciais e mantém o rótulo", async () => {
  await renderScreen(<Avatar name="Ana Souza" size={40} />);
  expect(screen.getByLabelText("Iniciais de Ana Souza")).toBeTruthy();
  expect(screen.getByText("AS")).toBeTruthy();
});

test("Avatar com fileId usa a URL assinada e, se a imagem falhar, volta às iniciais", async () => {
  await renderScreen(<Avatar name="Ana Souza" size={40} fileId="f1" />);
  const photo = await screen.findByTestId("avatar-photo");
  expect(photo.props.source).toEqual({ uri: "http://api.test/files/f1/content?token=t" });
  expect(screen.getByLabelText("Iniciais de Ana Souza")).toBeTruthy();
  await fireEvent(photo, "error");
  expect(screen.queryByTestId("avatar-photo")).toBeNull();
  expect(screen.getByText("AS")).toBeTruthy();
});

test("Avatar sem rede para buscar a URL fica nas iniciais", async () => {
  apiMock.mockRejectedValue(new ApiError(0, "Sem conexão com o servidor", true));
  await renderScreen(<Avatar name="Ana Souza" size={40} fileId="f1" />);
  await waitFor(() => expect(calls("GET", "/files/f1/link")).toHaveLength(1));
  expect(screen.queryByTestId("avatar-photo")).toBeNull();
  expect(screen.getByText("AS")).toBeTruthy();
});

// --- AuthorLine ------------------------------------------------------------------------------

test("AuthorLine mostra nome, @usuário e o tempo; sem nome usa o @usuário", async () => {
  await renderScreen(<AuthorLine author={author} createdAt="2020-01-01T00:00:00Z" />);
  expect(screen.getByText("Ana Souza")).toBeTruthy();
  expect(screen.getByText(/@ana/)).toBeTruthy();
  await renderScreen(<AuthorLine author={{ ...author, display_name: null }} createdAt="2020-01-01T00:00:00Z" />);
  expect(screen.getAllByText("@ana").length).toBeGreaterThan(0);
});

// --- PostCard --------------------------------------------------------------------------------

describe("PostCard: aviso de IA", () => {
  test("post_card mostra o selo de IA quando ai_generated", async () => {
    await renderScreen(<PostCard post={post({ ai_generated: true })} />);
    expect(screen.getByText("Contém conteúdo gerado por IA")).toBeTruthy();
    expect(screen.getByLabelText("Contém conteúdo gerado por IA")).toBeTruthy();
  });

  test("sem ai_generated (ou falso) nao mostra o selo", async () => {
    await renderScreen(<PostCard post={post({ ai_generated: false })} />);
    expect(screen.queryByText(/gerado por IA/)).toBeNull();
    await screen.unmount();
    await renderScreen(<PostCard post={post()} />);
    expect(screen.queryByText(/gerado por IA/)).toBeNull();
  });
});

describe("PostCard", () => {
  test("mostra autor, tipo, título, corpo e contadores", async () => {
    await renderScreen(<PostCard post={post({ kind: "doubt" })} />);
    expect(screen.getByText("Ana Souza")).toBeTruthy();
    expect(screen.getByText("Dúvida")).toBeTruthy();
    expect(screen.getByText("Probabilidade condicional")).toBeTruthy();
    expect(screen.getByText("Alguém me explica o denominador?")).toBeTruthy();
    expect(screen.getByText("3 apoios")).toBeTruthy();
    expect(screen.getByText("2 comentários")).toBeTruthy();
  });

  test("contadores no singular", async () => {
    await renderScreen(<PostCard post={post({ support_count: 1, comment_count: 1 })} />);
    expect(screen.getByText("1 apoio")).toBeTruthy();
    expect(screen.getByText("1 comentário")).toBeTruthy();
  });

  test("<script> aparece como texto, nunca interpretado", async () => {
    const evil = '<script>alert("x")</script> **negrito** <b>b</b>';
    await renderScreen(<PostCard post={post({ title: evil, body: evil })} />);
    expect(screen.getAllByText(evil).length).toBe(2);
  });

  test("status em_analise mostra o selo", async () => {
    await renderScreen(<PostCard post={post({ status: "em_analise" })} />);
    expect(screen.getByText("Em análise")).toBeTruthy();
  });

  test("post visível não tem selo de análise", async () => {
    await renderScreen(<PostCard post={post()} />);
    expect(screen.queryByText("Em análise")).toBeNull();
  });

  test("imagem anexada tem rótulo de acessibilidade, com a URL assinada", async () => {
    const attachments = [
      { file_id: "f1", mime: "image/png" },
      { file_id: "f2", mime: "image/jpeg" },
    ];
    await renderScreen(<PostCard post={post({ attachments })} />);
    expect(await screen.findByLabelText("Abrir imagem 1 de 2 da publicação de Ana Souza")).toBeTruthy();
    expect(await screen.findByLabelText("Abrir imagem 2 de 2 da publicação de Ana Souza")).toBeTruthy();
    expect(screen.getAllByRole("imagebutton")).toHaveLength(2);
    expect(photo("f1").props.source).toEqual({ uri: "http://api.test/files/f1/content?token=t" });
  });

  test("PDF vira uma linha com 'Abrir' que abre pelo link assinado", async () => {
    await renderScreen(<PostCard post={post({ attachments: [{ file_id: "f9", mime: "application/pdf" }] })} />);
    expect(screen.getByText("PDF")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Abrir PDF" }));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith("http://api.test/files/f9/content?token=t"));
  });

  test("conquista aparece como cartão de texto (do corpo que o servidor montou)", async () => {
    const achievement = { type: "streak", value: 5, unit: "days", computed_at: "2026-12-23T10:00:00Z" } as const;
    await renderScreen(
      <PostCard post={post({ kind: "achievement", title: null, body: "Sequência de 5 dias de estudo", achievement })} />,
    );
    expect(screen.getByText("Sequência de 5 dias de estudo")).toBeTruthy();
    expect(screen.getByText("Conquista")).toBeTruthy();
  });

  test("conquista sem corpo usa o retrato do servidor (estudo na semana)", async () => {
    const achievement = { type: "week_study", value: 150, unit: "minutes", computed_at: "2026-12-23T10:00:00Z" } as const;
    await renderScreen(<PostCard post={post({ kind: "achievement", title: null, body: null, achievement })} />);
    expect(screen.getByText("Estudei 2 h 30 min nos últimos 7 dias")).toBeTruthy();
  });

  test("onOpen é chamado ao tocar no cabeçalho do cartão", async () => {
    const onOpen = jest.fn();
    await renderScreen(<PostCard post={post()} onOpen={onOpen} />);
    await fireEvent.press(screen.getByRole("button", { name: /^Abrir publicação de Ana Souza: Probabilidade condicional/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test("sem onOpen o cabeçalho não é um botão", async () => {
    await renderScreen(<PostCard post={post()} />);
    expect(screen.queryByRole("button", { name: /Abrir publicação/ })).toBeNull();
  });

  test("na lista (compact) o corpo tem no máximo 6 linhas; aberto, inteiro", async () => {
    await renderScreen(<PostCard post={post()} compact />);
    expect(screen.getByText("Alguém me explica o denominador?").props.numberOfLines).toBe(6);
    await renderScreen(<PostCard post={post({ body: "Texto completo" })} />);
    expect(screen.getByText("Texto completo").props.numberOfLines).toBeUndefined();
  });

  test("mostra matéria e assunto quando existem", async () => {
    await renderScreen(
      <PostCard
        post={post({ subject: { id: "s1", name: "Matemática" }, topic: { id: "t1", name: "Probabilidade" } })}
      />,
    );
    expect(screen.getByText("Matemática · Probabilidade")).toBeTruthy();
  });

  test("no tema escuro o texto sobre pastel continua escuro (onPastel)", async () => {
    const achievement = { type: "streak", value: 5, unit: "days", computed_at: "2026-12-23T10:00:00Z" } as const;
    await renderScreen(
      <PostCard post={post({ kind: "achievement", status: "em_analise", body: "Sequência de 5 dias de estudo", achievement })} />,
      { scheme: "dark" },
    );
    for (const text of ["Sequência de 5 dias de estudo", "Conquista", "Em análise"]) {
      const style = StyleSheet.flatten(screen.getByText(text).props.style as never) as { color: string };
      expect(style.color).toBe(darkColors.onPastel);
    }
  });

  test("a questão do post aparece dentro do cartão", async () => {
    await renderScreen(<PostCard post={post({ kind: "question", title: null, body: null, question: question() })} />);
    expect(screen.getByText("Quanto é 2 + 2?")).toBeTruthy();
    expect(screen.getByText("Questão")).toBeTruthy();
  });
});

// --- QuestionBlock ---------------------------------------------------------------------------

describe("QuestionBlock", () => {
  const answer = (over = {}) => ({ is_correct: false, correct_index: 1, explanation: "2 + 2 = 4", ...over });

  test("antes de responder não mostra gabarito nem explicação", async () => {
    await renderScreen(<QuestionBlock postId="p1" question={question()} answerCount={7} />);
    expect(screen.getByText("Quanto é 2 + 2?")).toBeTruthy();
    expect(screen.queryByText("Correta")).toBeNull();
    expect(screen.queryByText("Incorreta")).toBeNull();
    expect(screen.queryByText(/2 \+ 2 = 4/)).toBeNull();
    expect(screen.queryByText(/pessoas? respond/)).toBeNull();
  });

  test("ao responder errado mostra 'Incorreta' com ícone, a certa, a explicação e quantas responderam", async () => {
    apiMock.mockResolvedValueOnce(answer());
    await renderScreen(<QuestionBlock postId="p1" question={question()} answerCount={7} />);
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa A, 3" }));
    expect(await screen.findByText("Incorreta")).toBeTruthy();
    expect(screen.getByTestId("result-icon-wrong")).toBeTruthy();
    expect(screen.getByText("2 + 2 = 4")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Errado: alternativa A, 3" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Certo: alternativa B, 4" })).toBeTruthy();
    expect(screen.getByText("7 pessoas responderam")).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith("/posts/p1/answer", { method: "POST", body: { choice_index: 0 } });
  });

  test("ao acertar mostra 'Correta' com ícone", async () => {
    apiMock.mockResolvedValueOnce(answer({ is_correct: true }));
    await renderScreen(<QuestionBlock postId="p1" question={question()} answerCount={1} />);
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa B, 4" }));
    expect(await screen.findByText("Correta")).toBeTruthy();
    expect(screen.getByTestId("result-icon-right")).toBeTruthy();
    expect(screen.getByText("1 pessoa respondeu")).toBeTruthy();
  });

  test("toca uma alternativa só uma vez: depois de enviar, ficam desabilitadas e a API não é chamada de novo", async () => {
    let finish!: (v: unknown) => void;
    apiMock.mockReturnValueOnce(new Promise((r) => (finish = r)));
    await renderScreen(<QuestionBlock postId="p1" question={question()} answerCount={0} />);
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa A, 3" }));
    // Em andamento: um segundo toque (em outra alternativa) é ignorado.
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa B, 4" }));
    expect(calls("POST", "/posts/p1/answer")).toHaveLength(1);
    await act(async () => finish(answer()));
    await screen.findByText("Incorreta");
    // Depois de responder: continuam sem efeito.
    await fireEvent.press(screen.getByRole("button", { name: "Errado: alternativa A, 3" }));
    await fireEvent.press(screen.getByRole("button", { name: "Certo: alternativa B, 4" }));
    expect(calls("POST", "/posts/p1/answer")).toHaveLength(1);
    for (const name of [/lternativa A/, /lternativa B/, /lternativa C/]) {
      expect(screen.getByRole("button", { name }).props.accessibilityState.disabled).toBe(true);
    }
  });

  test("resposta que já veio do servidor aparece sem chamar a API", async () => {
    await renderScreen(
      <QuestionBlock
        postId="p1"
        question={question({ my_answer_index: 2, correct_index: 1, explanation: "porque 4" })}
        answerCount={3}
      />,
    );
    expect(screen.getByText("Incorreta")).toBeTruthy();
    expect(screen.getByText("porque 4")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Errado: alternativa C, 5" })).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  test("o autor vê o gabarito sem ter respondido, e não há 'Correta/Incorreta'", async () => {
    await renderScreen(
      <QuestionBlock postId="p1" question={question({ correct_index: 1, explanation: "porque 4" })} answerCount={2} />,
    );
    expect(screen.getByRole("button", { name: "Certo: alternativa B, 4" })).toBeTruthy();
    expect(screen.getByText("porque 4")).toBeTruthy();
    expect(screen.queryByText("Correta")).toBeNull();
    expect(screen.queryByText("Incorreta")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa A, 3" }));
    expect(apiMock).not.toHaveBeenCalled();
  });

  test("questão discursiva não tem alternativas nem chama a API", async () => {
    await renderScreen(<QuestionBlock postId="p1" question={question({ choices: null })} answerCount={0} />);
    expect(screen.getByText("Quanto é 2 + 2?")).toBeTruthy();
    expect(screen.getByText("Questão para discussão nos comentários")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("429 ao responder mostra a mensagem do servidor e deixa tentar de novo", async () => {
    apiMock.mockRejectedValueOnce(new ApiError(429, "Muitas tentativas. Aguarde e tente de novo."));
    apiMock.mockResolvedValueOnce(answer({ is_correct: true }));
    await renderScreen(<QuestionBlock postId="p1" question={question()} answerCount={0} />);
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa B, 4" }));
    expect(await screen.findByText("Muitas tentativas. Aguarde e tente de novo.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Alternativa B, 4" }));
    expect(await screen.findByText("Correta")).toBeTruthy();
    expect(calls("POST", "/posts/p1/answer")).toHaveLength(2);
  });
});

// --- AttachmentGallery -----------------------------------------------------------------------

describe("AttachmentGallery", () => {
  test("enquanto carrega mostra um espaço acessível; se falhar, 'Imagem indisponível'", async () => {
    let fail!: () => void;
    apiMock.mockReturnValue(new Promise((_, reject) => (fail = () => reject(new ApiError(404, "Arquivo nao encontrado")))));
    await renderScreen(<AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />);
    expect(screen.getByLabelText("Carregando imagem 1 de 1")).toBeTruthy();
    await act(async () => fail());
    expect(await screen.findByText("Imagem indisponível")).toBeTruthy();
  });

  test("imagem que não carrega no aparelho também vira 'Imagem indisponível'", async () => {
    await renderScreen(<AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />);
    const img = await screen.findByTestId("gallery-image-f1", HIDDEN);
    await fireEvent(img, "error");
    expect(await screen.findByText("Imagem indisponível")).toBeTruthy();
  });

  test("tocar na imagem abre o arquivo inteiro pelo link assinado", async () => {
    await renderScreen(<AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />);
    await fireEvent.press(await screen.findByRole("imagebutton", { name: "Abrir imagem 1 de 1 da publicação de Ana" }));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith("http://api.test/files/f1/content?token=t"));
  });

  test("falha ao abrir a imagem mostra mensagem e mantém a imagem", async () => {
    openBrowser.mockRejectedValue(new Error("falhou"));
    await renderScreen(<AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />);
    await fireEvent.press(await screen.findByRole("imagebutton"));
    expect(await screen.findByText("Não foi possível abrir o arquivo. Tente de novo.")).toBeTruthy();
    expect(photo("f1")).toBeTruthy();
  });

  test.each([
    ["no detalhe a imagem aparece inteira", false, "contain"],
    ["na lista a imagem pode ser cortada", true, "cover"],
  ] as const)("%s", async (_caso, compact, mode) => {
    await renderScreen(
      <PostCard post={post({ attachments: [{ file_id: "f1", mime: "image/png" }] })} compact={compact} />,
    );
    await screen.findByRole("imagebutton");
    expect(photo("f1").props.resizeMode).toBe(mode);
  });

  test("vários PDFs são numerados e falha ao abrir mostra mensagem", async () => {
    openBrowser.mockRejectedValue(new Error("falhou"));
    await renderScreen(
      <AttachmentGallery
        attachments={[
          { file_id: "a", mime: "application/pdf" },
          { file_id: "b", mime: "application/pdf" },
        ]}
        authorName="Ana"
      />,
    );
    expect(screen.getByText("PDF 1")).toBeTruthy();
    expect(screen.getByText("PDF 2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Abrir PDF 2" }));
    expect(await screen.findByText("Não foi possível abrir o arquivo. Tente de novo.")).toBeTruthy();
  });
});

// --- URL assinada vencida: foto e anexo se recuperam -------------------------------------------

describe("URL de arquivo renovada", () => {
  let token: string;
  let linkFails: boolean;
  beforeEach(() => {
    token = "t1";
    linkFails = false;
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith("/files/") && path.endsWith("/link")) {
        if (linkFails) throw new ApiError(500, "Erro 500");
        return { path: `/files/f1/content?token=${token}`, expires_in: 300 };
      }
      throw new ApiError(404, "x");
    });
  });
  const refetchLink = (client: { invalidateQueries: (o: { queryKey: readonly unknown[] }) => Promise<void> }) =>
    act(async () => {
      await client.invalidateQueries({ queryKey: ["social", "file-url"] });
    });

  test("galeria: depois de falhar com a URL vencida, a URL nova volta a exibir a imagem", async () => {
    const { client } = await renderScreen(
      <AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />,
    );
    const img = await screen.findByTestId("gallery-image-f1", HIDDEN);
    expect(img.props.source).toEqual({ uri: "http://api.test/files/f1/content?token=t1" });
    await fireEvent(img, "error");
    expect(await screen.findByText("Imagem indisponível")).toBeTruthy();

    token = "t2";
    await refetchLink(client);
    const again = await screen.findByTestId("gallery-image-f1", HIDDEN);
    expect(again.props.source).toEqual({ uri: "http://api.test/files/f1/content?token=t2" });
    expect(screen.queryByText("Imagem indisponível")).toBeNull();
  });

  test("avatar: depois de falhar com a URL vencida, a URL nova volta a exibir a foto", async () => {
    const { client } = await renderScreen(<Avatar name="Ana Souza" size={40} fileId="f1" />);
    await fireEvent(await screen.findByTestId("avatar-photo"), "error");
    expect(screen.queryByTestId("avatar-photo")).toBeNull();

    token = "t2";
    await refetchLink(client);
    const photo = await screen.findByTestId("avatar-photo");
    expect(photo.props.source).toEqual({ uri: "http://api.test/files/f1/content?token=t2" });
  });

  test("galeria: um refetch que falha mantém a imagem que já estava na tela", async () => {
    const { client } = await renderScreen(
      <AttachmentGallery attachments={[{ file_id: "f1", mime: "image/png" }]} authorName="Ana" />,
    );
    await screen.findByTestId("gallery-image-f1", HIDDEN);
    linkFails = true;
    await refetchLink(client);
    await waitFor(() => expect(calls("GET", "/files/f1/link").length).toBeGreaterThan(1));
    expect(screen.getByLabelText("Abrir imagem 1 de 1 da publicação de Ana")).toBeTruthy();
    expect(screen.queryByText("Imagem indisponível")).toBeNull();
  });

  test("avatar: um refetch que falha mantém a foto", async () => {
    const { client } = await renderScreen(<Avatar name="Ana Souza" size={40} fileId="f1" />);
    await screen.findByTestId("avatar-photo");
    linkFails = true;
    await refetchLink(client);
    await waitFor(() => expect(calls("GET", "/files/f1/link").length).toBeGreaterThan(1));
    expect(screen.getByTestId("avatar-photo")).toBeTruthy();
  });
});

// --- SaveToSubjectSheet ----------------------------------------------------------------------

describe("SaveToSubjectSheet", () => {
  const cards = [
    { subject_id: "s-fis", name: "Física" },
    { subject_id: "s-mat", name: "Matemática" },
  ];
  beforeEach(() => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/learn/subjects") return cards;
      if (path === "/posts/p1/save-to-subject" && init?.method === "POST") return [{ id: "m1" }];
      throw new ApiError(404, "x");
    });
  });

  test("lista as matérias, salva na escolhida e confirma", async () => {
    const onClose = jest.fn();
    await renderScreen(<SaveToSubjectSheet postId="p1" visible onClose={onClose} />);
    expect(await screen.findByRole("button", { name: "Salvar em Física" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salvar em Matemática" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Salvar em Matemática" }));
    expect(await screen.findByText("Salvo em Matemática")).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith("/posts/p1/save-to-subject", {
      method: "POST",
      body: { subject_id: "s-mat" },
    });
    await fireEvent.press(screen.getByRole("button", { name: "Fechar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("409 mostra 'Já salvo nesta matéria'", async () => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/learn/subjects") return cards;
      if (init?.method === "POST") throw new ApiError(409, "Este post ja esta nesta materia");
      throw new ApiError(404, "x");
    });
    await renderScreen(<SaveToSubjectSheet postId="p1" visible onClose={jest.fn()} />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvar em Física" }));
    expect(await screen.findByText("Já salvo nesta matéria")).toBeTruthy();
    expect(screen.queryByText(/^Salvo em/)).toBeNull();
  });

  test("503 do storage mostra mensagem clara e deixa tentar de novo", async () => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/learn/subjects") return cards;
      if (init?.method === "POST") throw new ApiError(503, "Nao foi possivel copiar o material agora. Tente de novo.");
      throw new ApiError(404, "x");
    });
    await renderScreen(<SaveToSubjectSheet postId="p1" visible onClose={jest.fn()} />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvar em Física" }));
    expect(await screen.findByText("Não foi possível copiar agora. Tente de novo em instantes.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salvar em Física" }).props.accessibilityState.disabled).toBe(false);
  });

  test("sem matérias orienta a adicionar uma", async () => {
    apiMock.mockImplementation(async () => []);
    await renderScreen(<SaveToSubjectSheet postId="p1" visible onClose={jest.fn()} />);
    expect(await screen.findByText(/Adicione uma matéria na aba Aprender/)).toBeTruthy();
  });

  test("fechada não renderiza nada", async () => {
    await renderScreen(<SaveToSubjectSheet postId="p1" visible={false} onClose={jest.fn()} />);
    expect(screen.queryByText("Salvar na matéria")).toBeNull();
    expect(screen.queryByRole("button", { name: "Fechar" })).toBeNull();
  });
});

// --- RestrictedBanner ------------------------------------------------------------------------

describe("RestrictedBanner", () => {
  const withMe = (m: Me) => apiMock.mockImplementation(async (path: string) => {
    if (path === "/me") return m;
    throw new ApiError(404, "x");
  });

  test("aparece para menor restrito e explica o que falta", async () => {
    withMe(me({ is_restricted_minor: true, birth_date: "2014-01-01" }));
    await renderScreen(<RestrictedBanner />);
    expect(await screen.findByText(/18 anos ou mais/)).toBeTruthy();
    expect(screen.getByText(/ler, apoiar e salvar/)).toBeTruthy();
  });

  test("aparece para quem não tem username", async () => {
    withMe(me({ username: null }));
    await renderScreen(<RestrictedBanner />);
    expect(await screen.findByText(/nome de usuário/)).toBeTruthy();
  });

  test("sem data de nascimento e sem username pede os dois", async () => {
    withMe(me({ username: null, birth_date: null, is_restricted_minor: true }));
    await renderScreen(<RestrictedBanner />);
    const text = await screen.findByText(/data de nascimento/);
    expect(text.props.children).toMatch(/nome de usuário/);
  });

  test("some para adulto com username", async () => {
    withMe(me());
    const { toJSON } = await renderScreen(<RestrictedBanner />);
    await waitFor(() => expect(calls("GET", "/me")).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByText(/18 anos/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Editar perfil" })).toBeNull();
    expect(JSON.stringify(toJSON())).not.toContain("Editar perfil");
  });

  test("o botão leva à edição do perfil", async () => {
    withMe(me({ username: null }));
    await renderScreen(<RestrictedBanner />);
    await fireEvent.press(await screen.findByRole("button", { name: "Editar perfil" }));
    expect(router.push).toHaveBeenCalledWith("/voce/editar-perfil");
  });
});

// --- share -----------------------------------------------------------------------------------

describe("share", () => {
  test("canShare só para audiência pública e post visível", () => {
    expect(canShare(post({ audience: "public" }))).toBe(true);
    expect(canShare(post({ audience: "followers" }))).toBe(false);
    expect(canShare(post({ audience: "only_author" }))).toBe(false);
    expect(canShare(post({ audience: "public", status: "em_analise" }))).toBe(false);
  });

  test("sharePost manda 200 caracteres do corpo e o @autor, sem link", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    await sharePost(post({ body: "a".repeat(500) }));
    const arg = spy.mock.calls[0][0];
    expect(arg.message).toBe(`${"a".repeat(200)}…\n— @ana`);
    expect(arg.message).not.toMatch(/https?:|www\./);
    expect(arg.title).toBe("Probabilidade condicional");
    spy.mockRestore();
  });

  test("sem corpo usa o título; sem os dois, o enunciado; texto curto não ganha reticências", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    await sharePost(post({ body: null, title: "Só o título" }));
    expect(spy.mock.calls[0][0].message).toBe("Só o título\n— @ana");
    await sharePost(post({ body: null, title: null, kind: "question", question: question() }));
    expect(spy.mock.calls[1][0].message).toBe("Quanto é 2 + 2?\n— @ana");
    await sharePost(post({ body: null, title: null }));
    expect(spy.mock.calls[2][0].message).toBe("Publicação de @ana");
    spy.mockRestore();
  });

  test("não compartilha post que não é público", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    await sharePost(post({ audience: "followers" }));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

test("messageTime: só a hora hoje, com a data antes disso e o ano se for outro", () => {
  const now = new Date(2026, 11, 24, 18, 0);
  const time = (...d: [number, number, number, number, number]) => messageTime(new Date(...d).toISOString(), now);
  expect(time(2026, 11, 24, 9, 5)).toBe("09:05");
  expect(time(2026, 11, 23, 23, 59)).toBe("23/12 23:59");
  expect(time(2025, 0, 2, 10, 0)).toBe("02/01/2025 10:00");
});
