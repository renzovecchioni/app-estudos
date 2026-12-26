import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { router, Slot } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api, uploadWithProgress } from "@/api/client";
import * as TabsLayout from "@/app/(tabs)/_layout";
import * as IaLayout from "@/app/(tabs)/ia/_layout";
import RecordingNowScreen from "@/app/(tabs)/ia/gravar/gravando";
import RecordingScreen from "@/app/(tabs)/ia/gravar/[id]";
import RecordScreen from "@/app/(tabs)/ia/gravar/index";
import RecordingsScreen from "@/app/(tabs)/ia/gravar/lista";
import { clearHandoff } from "@/features/ia/recordingHandoff";
import { ThemeProvider } from "@/ui/theme";

import { mockAudio } from "../__mocks__/expo-audio";
import { consent, me, recording, usage } from "./helpers/ai";

// O roteador REAL: Voltar no meio da aula desmontaria a tela e perderia o áudio. O bloqueio, e a saída
// que ele precisa deixar passar depois de cancelar ou enviar, só existem no estado de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
  uploadWithProgress: jest.fn(),
}));

let client: QueryClient;
let view: Awaited<ReturnType<typeof renderRouter>>;
let deleted: number;

beforeEach(() => {
  mockAudio.mockReset();
  clearHandoff();
  deleted = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  (uploadWithProgress as jest.Mock).mockReset().mockResolvedValue(recording({ status: "queued" }));
  (api as jest.Mock).mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me();
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path === "/settings") return {};
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [{ subject_id: "s1", name: "Probabilidade" }];
    if (path === "/recordings" && method === "POST") return recording();
    if (path === "/recordings/r1/notes") return recording();
    if (path === "/recordings/r1" && method === "GET") return recording({ status: "queued", duration_ms: 90_000 });
    if (path === "/recordings") return { items: [recording({ status: "queued" })], next_cursor: null };
    if (path === "/recordings/r1" && method === "DELETE") return void deleted++;
    throw new ApiError(500, `rota inesperada ${method} ${path}`);
  });
});
afterEach(() => client.clear());

const Empty = () => null;
const routes = {
  _layout: () => (
    <QueryClientProvider client={client}>
      <ThemeProvider scheme="light">
        <Slot />
      </ThemeProvider>
    </QueryClientProvider>
  ),
  "(tabs)/_layout": TabsLayout,
  "(tabs)/ia/_layout": IaLayout,
  "(tabs)/ia/index": Empty,
  "(tabs)/ia/gravar/index": RecordScreen,
  "(tabs)/ia/gravar/gravando": RecordingNowScreen,
  "(tabs)/ia/gravar/lista": RecordingsScreen,
  "(tabs)/ia/gravar/[id]": RecordingScreen,
  "(tabs)/rede/index": Empty,
  "(tabs)/comunidades/index": Empty,
  "(tabs)/aprender/index": Empty,
  "(tabs)/voce/index": Empty,
};

const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole("button", { name }));

async function startLesson() {
  view = await renderRouter(routes, { initialUrl: "/ia/gravar" });
  await press("Matéria Probabilidade");
  await fireEvent.press(await screen.findByRole("checkbox"));
  await press("Começar a gravar");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar/gravando"));
  await screen.findByText("Gravando");
}

test("Voltar no meio da aula não sai da tela: pergunta, e descartar volta ao preparo", async () => {
  await startLesson();
  await act(async () => router.back());
  expect(view.getPathname()).toBe("/ia/gravar/gravando");
  expect(await screen.findByText(/serão apagados/)).toBeTruthy();
  expect(mockAudio.recorder!.phase).toBe("recording");

  await press("Descartar gravação");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar"));
  expect(deleted).toBe(1);
});

test("depois do envio a saída é livre e leva ao hub", async () => {
  await startLesson();
  await press("Parar e enviar");
  await screen.findByText("Aula enviada");
  await press("Voltar para a IA");
  await waitFor(() => expect(view.getPathname()).toBe("/ia"));
  expect(deleted).toBe(0);
});

test("depois do envio, acompanhar abre a gravação no lugar da tela de gravar; Voltar vai ao preparo e a lista abre a mesma gravação", async () => {
  await startLesson();
  await press("Parar e enviar");
  await screen.findByText("Aula enviada");
  await press("Acompanhar o processamento");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar/r1"));
  expect(await screen.findByLabelText("Na fila: etapa atual")).toBeTruthy();

  await press("Minhas gravações");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar/lista"));
  await press(/Abrir a gravação/);
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar/r1"));
});

test("a lista de gravações abre a partir do preparo", async () => {
  view = await renderRouter(routes, { initialUrl: "/ia/gravar" });
  await press("Minhas gravações");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/gravar/lista"));
  expect(await screen.findByText("Aula de 26/12/2026")).toBeTruthy();
});
