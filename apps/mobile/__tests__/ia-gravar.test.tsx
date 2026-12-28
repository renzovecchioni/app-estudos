import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { StrictMode, useEffect, useState } from "react";
import { AppState, Linking, Platform } from "react-native";

import { ApiError, api, refreshSession, uploadWithProgress } from "@/api/client";
import { useSession } from "@/api/session";
import type { AiConsent, AiUsage, RecordingDetail, RecordingIn, RecordingNote, RecordingStatus } from "@/api/types";
import RecordingNowScreen from "@/app/(tabs)/ia/gravar/gravando";
import RecordScreen from "@/app/(tabs)/ia/gravar/index";
import { RECORDING_OPTIONS } from "@/features/ia/audio";
import { ProcessingSteps } from "@/features/ia/ProcessingSteps";
import {
  formatElapsed,
  MAX_AUDIO_BYTES,
  MAX_DURATION_MS,
  MAX_MINUTES,
  nextState,
  noteAt,
  shouldAutoStop,
  shouldWarnLimit,
  type RecorderEvent,
  type RecorderState,
} from "@/features/ia/recording";
import { clearHandoff, handOffRecording, peekHandoff } from "@/features/ia/recordingHandoff";

import { mockAudio, requestRecordingPermissionsAsync, setAudioModeAsync } from "../__mocks__/expo-audio";
import { mockDisk } from "../__mocks__/expo-file-system";
import { consent as makeConsent, me as makeMe, recording, usage as makeUsage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  canGoBack: jest.fn(() => true),
};
// O bloqueio real de saída é provado em `ia-gravar-navegacao.test.tsx`.
let mockPrevent: { blocked: boolean; onBlocked: () => void };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (effect: () => void | (() => void)) => require("./helpers/render").useFocusEffect(effect),
  usePreventRemove: (blocked: boolean, onBlocked: () => void) => void (mockPrevent = { blocked, onBlocked }),
}));
// O que está guardado como tokens; `null` = nada (a renovação antes do envio acontece).
let mockStoredTokens: string | null = null;
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => mockStoredTokens,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
  uploadWithProgress: jest.fn(),
  refreshSession: jest.fn(async () => true),
}));

const apiMock = api as jest.Mock;
const uploadMock = uploadWithProgress as jest.Mock;
const refreshMock = refreshSession as jest.Mock;

const MIN = 60_000;
const AUDIO = "file:///cache/Audio/aula.m4a";
/** O FormData do React Native guarda a parte `{ uri }` como objeto; o do Node a viraria em texto. */
class NativeFormData {
  _parts: [string, unknown][] = [];
  append(name: string, value: unknown) {
    this._parts.push([name, value]);
  }
}
const RealFormData = globalThis.FormData;
const parts = (u: Upload) => (u.form as unknown as NativeFormData)._parts;
const network = () => new ApiError(0, "Sem conexão com o servidor", true);

// --- servidor de mentira -----------------------------------------------------------------------

let usage: AiUsage;
let consent: AiConsent;
let stored: Record<string, RecordingDetail>;
let log: string[]; // ordem do que chegou ao servidor
let creates: RecordingIn[];
let notesSent: RecordingNote[][];
let createError: ApiError | null;
let lostCreate: "created" | "not_created" | null;
let deleteError: ApiError | null;
let listFails: boolean;
type Upload = {
  id: string;
  form: FormData;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
  /** O servidor aceita e a resposta chega. */
  accept: () => void;
  /** O servidor aceita e a resposta se perde. */
  acceptButLose: () => void;
  fail: (error: ApiError) => void;
};
let uploads: Upload[];

const setStatus = (id: string, status: RecordingStatus) => void (stored[id] = { ...stored[id], status });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  globalThis.FormData = NativeFormData as never;
  mockAudio.mockReset();
  clearHandoff();
  usage = makeUsage();
  consent = makeConsent();
  stored = {};
  log = [];
  creates = [];
  notesSent = [];
  uploads = [];
  mockStoredTokens = null;
  createError = deleteError = null;
  lostCreate = null;
  listFails = false;
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return makeMe();
    if (path === "/ai/usage") return usage;
    if (path === "/ai/consent") return method === "PUT" ? (consent = makeConsent()) : consent;
    if (path === "/learn/subjects") return [{ subject_id: "s1", name: "Probabilidade" }, { subject_id: "s2", name: "Física" }];
    if (path === "/recordings" && method === "POST") {
      log.push("create");
      if (createError) throw createError;
      const body = init!.body as RecordingIn;
      creates.push(body);
      if (lostCreate === "not_created") throw network();
      const id = `r${creates.length}`;
      stored[id] = recording({
        id,
        subject_id: body.subject_id,
        title: body.title ?? "Aula de 26/12/2026",
        retention_days: body.retention_days ?? 30,
        created_at: new Date().toISOString(),
      });
      if (lostCreate === "created") throw network();
      return stored[id];
    }
    if (path === "/recordings") {
      if (listFails) throw network();
      return { items: Object.values(stored), next_cursor: null };
    }
    const match = path.match(/^\/recordings\/([^/]+)(\/notes)?$/);
    if (match) {
      const [, id, notes] = match;
      if (!stored[id]) throw new ApiError(404, "Gravação não encontrada");
      if (notes) {
        log.push("notes");
        if (stored[id].status !== "created") throw new ApiError(409, "O áudio já foi enviado: as notas não mudam mais");
        notesSent.push((init!.body as { notes: RecordingNote[] }).notes);
        return stored[id];
      }
      if (method === "DELETE") {
        log.push("delete");
        if (deleteError) throw deleteError;
        delete stored[id];
        return undefined;
      }
      return stored[id];
    }
    throw new ApiError(500, `rota inesperada ${method} ${path}`);
  });
  uploadMock.mockImplementation((path: string, form: FormData, opts: Pick<Upload, "onProgress" | "signal">) => {
    const id = path.split("/")[2];
    log.push("audio");
    return new Promise((resolve, reject) => {
      opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("abortado"), { name: "AbortError" })));
      uploads.push({
        id,
        form,
        ...opts,
        accept: () => {
          setStatus(id, "queued");
          resolve(stored[id]);
        },
        acceptButLose: () => {
          setStatus(id, "queued");
          reject(network());
        },
        fail: reject,
      });
    });
  });
});
afterEach(() => {
  globalThis.FormData = RealFormData;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole("button", { name }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const consentBox = () => screen.findByRole("checkbox", { name: /Tenho autorização/ });

async function elapse(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}
/** Salta o relógio em vez de simular milhares de leituras, e deixa uma leitura correr. */
async function jump(ms: number) {
  jest.setSystemTime(Date.now() + ms);
  await elapse(600);
}

async function fillForm() {
  await press("Matéria Probabilidade");
  await fireEvent.press(await consentBox());
}

/** Abre a tela que grava, com uma gravação já cadastrada, e espera o microfone. */
async function startRecording(over: { minutesLeft?: number | null } = {}) {
  stored.r1 = recording({ id: "r1" });
  handOffRecording({ id: "r1", subjectName: "Probabilidade", minutesLeft: 555, ...over });
  const view = await renderScreen(<RecordingNowScreen />);
  await screen.findByText("Gravando");
  return view;
}
const stopAndSend = async () => {
  await press("Parar e enviar");
  await waitFor(() => expect(uploads.length).toBeGreaterThan(0));
};

// --- lógica pura ---------------------------------------------------------------------------------

describe("recording.ts", () => {
  test("test_state_machine_allows_pause_resume_stop_and_forbids_invalid_transitions", () => {
    const run = (...events: RecorderEvent[]) => events.reduce<RecorderState>(nextState, "idle");
    expect(run("start")).toBe("recording");
    expect(run("start", "pause")).toBe("paused");
    expect(run("start", "pause", "resume")).toBe("recording");
    expect(run("start", "stop")).toBe("stopped");
    expect(run("start", "pause", "stop")).toBe("stopped");
    expect(run("start", "stop", "upload")).toBe("uploading");
    expect(run("start", "stop", "upload", "uploaded")).toBe("uploaded");
    expect(run("start", "stop", "upload", "fail")).toBe("failed");
    expect(run("start", "stop", "upload", "fail", "upload", "uploaded")).toBe("uploaded");

    // Toda transição que não está na lista devolve o MESMO estado.
    const allowed: Record<RecorderState, RecorderEvent[]> = {
      idle: ["start"],
      recording: ["pause", "stop"],
      paused: ["resume", "stop"],
      stopped: ["upload"],
      uploading: ["uploaded", "fail"],
      uploaded: [],
      failed: ["upload"],
    };
    const events: RecorderEvent[] = ["start", "pause", "resume", "stop", "upload", "uploaded", "fail"];
    for (const state of Object.keys(allowed) as RecorderState[]) {
      for (const event of events) {
        if (allowed[state].includes(event)) expect(nextState(state, event)).not.toBe(state);
        else expect(nextState(state, event)).toBe(state);
      }
    }
  });

  test("test_notes_carry_elapsed_time_and_are_capped_at_200", () => {
    expect(noteAt(65_400.7, "  Bayes  ")).toEqual({ t_ms: 65_401, text: "Bayes" });
    expect(noteAt(0, "a".repeat(250))!.text).toHaveLength(200);
    // Emoji no corte não vira meio caractere (o servidor recusa com 422).
    expect(noteAt(0, "a".repeat(199) + "😀😀")!.text).toBe("a".repeat(199) + "😀");
    expect(noteAt(0, "a\u0000b")!.text).toBe("ab");
    expect(noteAt(0, "   ")).toBeNull();
    expect(noteAt(0, "\u200B\u2060")).toBeNull();
    // O servidor recusa instante negativo ou acima do limite.
    expect(noteAt(-5, "x")!.t_ms).toBe(0);
    expect(noteAt(MAX_DURATION_MS + 900, "x")!.t_ms).toBe(MAX_DURATION_MS);
  });

  test("test_auto_stop_at_120_minutes_and_warning_at_110", () => {
    expect(MAX_MINUTES).toBe(120);
    expect(shouldWarnLimit(110 * MIN - 1)).toBe(false);
    expect(shouldWarnLimit(110 * MIN)).toBe(true);
    expect(shouldAutoStop(120 * MIN - 1)).toBe(false);
    expect(shouldAutoStop(120 * MIN)).toBe(true);
  });

  test("tempo decorrido em texto", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(65_900)).toBe("01:05");
    expect(formatElapsed(3_600_000 + 62_000)).toBe("1:01:02");
  });

  test("a taxa de gravação cabe em 40 MiB em 120 minutos, com folga para o contêiner", () => {
    expect(RECORDING_OPTIONS).toMatchObject({ numberOfChannels: 1, sampleRate: 16000, bitRate: 32000 });
    expect(RECORDING_OPTIONS.web.bitsPerSecond).toBe(32000);
    const bytes = (RECORDING_OPTIONS.bitRate / 8) * MAX_MINUTES * 60;
    expect(bytes).toBeLessThan(MAX_AUDIO_BYTES * 0.75);
  });
});

// --- preparo -------------------------------------------------------------------------------------

describe("preparo", () => {
  test("test_start_requires_subject_and_explicit_consent_checkbox_text_mentions_teacher_and_classmates", async () => {
    await renderScreen(<RecordScreen />);
    const box = await consentBox();
    expect(box.props.accessibilityLabel).toMatch(/professor/);
    expect(box.props.accessibilityLabel).toMatch(/colegas/);
    expect(box.props.accessibilityState.checked).toBe(false);
    expect(button("Começar a gravar").props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText("Escolha a matéria.")).toBeTruthy();

    await press("Matéria Probabilidade");
    expect(button("Começar a gravar").props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText("Confirme a autorização para gravar.")).toBeTruthy();

    await fireEvent.press(box);
    expect((await consentBox()).props.accessibilityState.checked).toBe(true);
    await press("Começar a gravar");
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/gravar/gravando"));
    expect(creates).toEqual([
      { subject_id: "s1", consent_recording: true, consent_version: "2026-12-26", retention_days: 30 },
    ]);
    expect(peekHandoff()).toEqual({ id: "r1", subjectName: "Probabilidade", minutesLeft: 555 });
    // A autorização vale para uma gravação: a próxima pede de novo.
    expect((await consentBox()).props.accessibilityState.checked).toBe(false);
  });

  test("toque duplo em começar cadastra uma gravação só", async () => {
    await renderScreen(<RecordScreen />);
    await fillForm();
    const start = button("Começar a gravar");
    await act(async () => {
      void fireEvent.press(start);
      void fireEvent.press(start);
    });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(creates).toHaveLength(1);
  });

  test("test_microphone_permission_denied_shows_how_to_enable_and_does_not_start", async () => {
    mockAudio.granted = false;
    mockAudio.canAskAgain = false;
    const settings = jest.spyOn(Linking, "openSettings").mockResolvedValue();
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    expect(await screen.findByText(/Sem a permissão do microfone.*ajustes do aparelho/)).toBeTruthy();
    expect(log).toEqual([]);
    expect(mockRouter.push).not.toHaveBeenCalled();
    await press("Abrir ajustes");
    expect(settings).toHaveBeenCalled();

    // Liberou nos ajustes: o mesmo botão agora segue.
    mockAudio.granted = true;
    await press("Começar a gravar");
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(screen.queryByText(/Sem a permissão do microfone/)).toBeNull();
  });

  test("test_503_without_transcriber_shows_clear_state_before_recording_starts", async () => {
    createError = new ApiError(503, "Transcrição indisponível: faster-whisper ausente");
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    expect(await screen.findByText(/A transcrição de aulas não está disponível agora/)).toBeTruthy();
    expect(screen.getByText(/A gravação não começou/)).toBeTruthy();
    expect(screen.queryByText(/faster-whisper/)).toBeNull();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockAudio.recorder).toBeNull();
    // Recusa clara do servidor: nada a conferir na lista.
    expect(apiMock.mock.calls.filter(([p, i]) => p === "/recordings" && !i?.method)).toHaveLength(0);
  });

  test("test_retention_picker_defaults_to_30_days", async () => {
    await renderScreen(<RecordScreen />);
    await consentBox();
    const selected = (days: number) => button(`Guardar por ${days} dias`).props.accessibilityState.selected;
    expect([7, 30, 90].map(selected)).toEqual([false, true, false]);
    await press("Guardar por 7 dias");
    await fillForm();
    await press("Começar a gravar");
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0].retention_days).toBe(7);
  });

  test("título opcional vai no cadastro sem espaços nas pontas", async () => {
    await renderScreen(<RecordScreen />);
    await fillForm();
    await fireEvent.changeText(screen.getByLabelText("Título (opcional)"), "  Aula 3 ");
    await press("Começar a gravar");
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0].title).toBe("Aula 3");
  });

  test("test_web_recorder_supported_or_clear_unsupported_message", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    const g = globalThis as { MediaRecorder?: unknown; navigator: { mediaDevices?: unknown } };
    const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    try {
      const unsupported = await renderScreen(<RecordScreen />);
      expect(await screen.findByText(/Este navegador não consegue gravar áudio/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Começar a gravar" })).toBeNull();
      await unsupported.unmount();

      g.MediaRecorder = class {};
      g.navigator.mediaDevices = { getUserMedia: () => {} };
      await renderScreen(<RecordScreen />);
      await fillForm();
      expect(screen.queryByText(/Este navegador não consegue gravar áudio/)).toBeNull();
      await press("Começar a gravar");
      await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
      expect(requestRecordingPermissionsAsync).toHaveBeenCalled();
    } finally {
      delete g.MediaRecorder;
      if (before) Object.defineProperty(globalThis, "navigator", before);
    }
  });

  test("sem o aceite da IA a tela volta ao cartão do hub", async () => {
    consent = makeConsent({ accepted: false });
    await renderScreen(<RecordScreen />);
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
  });

  test("consent_required no cadastro também volta ao hub", async () => {
    createError = new ApiError(403, "x", false, { code: "consent_required" });
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  test("cota de minutos: mostra o que resta e, esgotada, não deixa começar", async () => {
    const first = await renderScreen(<RecordScreen />);
    expect(await screen.findByText("Restam 555 de 600 minutos de gravação neste mês.")).toBeTruthy();
    await first.unmount();
    usage = makeUsage({ monthly_recording_minutes: { used: 600, limit: 600, resets_at: "2027-01-01T03:00:00Z" } });
    await renderScreen(<RecordScreen />);
    await fillForm();
    expect(await screen.findByText(/Você usou os 600 minutos de gravação deste mês. Renova em 01\/01\/2027/)).toBeTruthy();
    expect(button("Começar a gravar").props.accessibilityState.disabled).toBe(true);
  });

  test("gravações demais em aberto tem texto próprio", async () => {
    createError = new ApiError(409, "Você já tem gravações demais em aberto.");
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    expect(await screen.findByText(/5 gravações em aberto/)).toBeTruthy();
  });

  test("resposta do cadastro perdida: acha a gravação na lista e não cria outra", async () => {
    lostCreate = "created";
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/gravar/gravando"));
    expect(creates).toHaveLength(1);
    expect(peekHandoff()?.id).toBe("r1");
  });

  test("cadastro sem confirmação: avisa, e a nova tentativa confere a lista antes de cadastrar", async () => {
    lostCreate = "created";
    listFails = true;
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    await elapse(2000);
    expect(await screen.findByText(/Não deu para confirmar o cadastro.*Nada foi gravado/)).toBeTruthy();
    expect(mockRouter.push).not.toHaveBeenCalled();

    listFails = false;
    await press("Começar a gravar");
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(creates).toHaveLength(1); // a primeira estava lá
  });

  test("gravação antiga em aberto não é confundida com a deste pedido", async () => {
    stored.velha = recording({ id: "velha", created_at: new Date(Date.now() - 10 * MIN).toISOString() });
    lostCreate = "not_created";
    await renderScreen(<RecordScreen />);
    await fillForm();
    await press("Começar a gravar");
    await elapse(2000);
    expect(await screen.findByText(/Não deu para confirmar o cadastro/)).toBeTruthy();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

// --- gravando ------------------------------------------------------------------------------------

describe("gravando", () => {
  test("aberta sem uma gravação preparada não liga o microfone", async () => {
    await renderScreen(<RecordingNowScreen />);
    expect(await screen.findByText("Nenhuma gravação em andamento.")).toBeTruthy();
    expect(mockAudio.recorder).toBeNull();
    await press("Preparar uma gravação");
    expect(mockRouter.replace).toHaveBeenCalledWith("/ia/gravar");
  });

  test("test_controls_pause_resume_stop_and_cancel_with_confirmation", async () => {
    await startRecording();
    await elapse(65_000);
    expect(screen.getByText("01:05")).toBeTruthy();

    await press("Pausar");
    expect(await screen.findByText("Pausada")).toBeTruthy();
    await elapse(30_000);
    expect(screen.getByText("01:05")).toBeTruthy(); // a pausa não conta
    await press("Retomar");
    expect(await screen.findByText("Gravando")).toBeTruthy();
    await elapse(5_000);
    expect(screen.getByText("01:10")).toBeTruthy();

    // Cancelar só pergunta; "Continuar" não apaga nada.
    await press("Cancelar gravação");
    expect(log).toEqual([]);
    expect(screen.getByText(/O áudio, as notas e o cadastro desta gravação serão apagados/)).toBeTruthy();
    await press("Continuar gravando");
    expect(screen.queryByText(/serão apagados/)).toBeNull();
    expect(mockAudio.recorder!.phase).toBe("recording");

    await stopAndSend();
    expect(mockAudio.recorder!.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Enviando")).toBeTruthy();
  });

  test("test_cancel_deletes_server_record_and_discards_local_audio", async () => {
    await startRecording();
    await elapse(5_000);
    await press("Cancelar gravação");
    await press("Descartar gravação");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia/gravar"));
    expect(log).toEqual(["delete"]);
    expect(stored.r1).toBeUndefined();
    expect(mockAudio.recorder!.phase).toBe("stopped");
    expect(uploads).toHaveLength(0);
    expect(mockPrevent.blocked).toBe(false);
    // O arquivo saiu do disco do aparelho, e só ele foi apagado.
    expect(mockDisk.deleted).toEqual([AUDIO]);
    expect(mockDisk.files.has(AUDIO)).toBe(false);
  });

  test("cancelar sem conseguir apagar o arquivo local não diz que descartou, e deixa tentar de novo", async () => {
    await startRecording();
    mockDisk.deleteError = new Error("negado");
    await press("Cancelar gravação");
    await press("Descartar gravação");
    expect(await screen.findByText(/Não foi possível apagar o áudio deste aparelho/)).toBeTruthy();
    expect(screen.queryByText(/foi descartado deste aparelho/)).toBeNull();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    expect(stored.r1).toBeUndefined();

    mockDisk.deleteError = null;
    await press("Tentar apagar de novo");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia/gravar"));
    expect(mockDisk.deleted).toEqual([AUDIO]);
  });

  test("depois do envio o arquivo sai do aparelho; se não sair, a tela diz", async () => {
    await startRecording();
    await stopAndSend();
    expect(mockDisk.files.has(AUDIO)).toBe(true);
    await act(async () => uploads[0].accept());
    await screen.findByText("Aula enviada");
    expect(mockDisk.deleted).toEqual([AUDIO]);
    expect(screen.queryByText(/Não foi possível apagar o áudio/)).toBeNull();
  });

  test("envio feito com exclusão recusada: avisa que o áudio ficou no aparelho", async () => {
    await startRecording();
    await stopAndSend();
    mockDisk.deleteError = new Error("negado");
    await act(async () => uploads[0].accept());
    await screen.findByText("Aula enviada");
    expect(screen.getByText(/Não foi possível apagar o áudio deste aparelho/)).toBeTruthy();
  });

  test("sair da conta apaga a sobra de uma gravação", async () => {
    let session!: ReturnType<typeof useSession>;
    function Probe() {
      session = useSession();
      return null;
    }
    await renderScreen(<Probe />);
    mockDisk.files.add(AUDIO);
    await act(async () => session.signOut());
    expect(mockDisk.deleted).toEqual([AUDIO]);
  });

  test("sobra de uma gravação anterior é apagada ao começar outra", async () => {
    mockDisk.files.add("file:///cache/ExpoAudio/aula.m4a");
    await startRecording();
    expect(mockDisk.deleted).toEqual(["file:///cache/ExpoAudio/aula.m4a"]);
  });

  test("cancelar sem rede: o microfone para, avisa e deixa tentar de novo ou sair", async () => {
    deleteError = network();
    await startRecording();
    await press("Cancelar gravação");
    await press("Descartar gravação");
    expect(await screen.findByText(/foi descartado deste aparelho.*Não foi possível apagar o cadastro no servidor/)).toBeTruthy();
    expect(mockAudio.recorder!.phase).toBe("stopped");
    expect(screen.getByRole("button", { name: "Sair assim mesmo" })).toBeTruthy();
    deleteError = null;
    await press("Tentar apagar de novo");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia/gravar"));
  });

  test("cancelar durante o envio aborta o envio e apaga no servidor", async () => {
    await startRecording();
    await stopAndSend();
    await press("Cancelar gravação");
    await press("Descartar gravação");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia/gravar"));
    expect(uploads[0].signal.aborted).toBe(true);
    expect(log).toEqual(["notes", "audio", "delete"]);
  });

  test("voltar durante a gravação é bloqueado e pergunta antes de descartar", async () => {
    await startRecording();
    expect(mockPrevent.blocked).toBe(true);
    await act(async () => mockPrevent.onBlocked());
    expect(screen.getByText(/serão apagados/)).toBeTruthy();
    expect(log).toEqual([]);
  });

  test("test_upload_shows_progress_and_retry_keeps_the_local_file", async () => {
    await startRecording();
    await elapse(90_000);
    await stopAndSend();
    await act(async () => uploads[0].onProgress(0.42));
    expect(screen.getByText("Enviando o áudio: 42%")).toBeTruthy();
    expect(screen.getByRole("progressbar").props.accessibilityValue).toMatchObject({ now: 42 });
    await act(async () => uploads[0].onProgress(1));
    expect(screen.getByText(/Áudio enviado, aguardando o servidor/)).toBeTruthy();

    await act(async () => uploads[0].fail(new ApiError(500, "Erro 500")));
    expect(await screen.findByText("O envio falhou")).toBeTruthy();
    expect(screen.getByText(/Ao sair desta tela ele não pode mais ser enviado/)).toBeTruthy();

    await press("Tentar de novo");
    await waitFor(() => expect(uploads).toHaveLength(2));
    // O mesmo arquivo e a mesma duração, sem gravar outra vez.
    expect(parts(uploads[1])).toEqual(parts(uploads[0]));
    expect(parts(uploads[0])).toEqual([
      ["file", { uri: "file:///cache/Audio/aula.m4a", name: "aula.m4a", type: "audio/mp4" }],
      ["duration_ms", expect.any(String)],
    ]);
    const duration = Number(parts(uploads[0])[1][1]);
    expect(duration).toBeGreaterThanOrEqual(90_000);
    expect(duration).toBeLessThan(92_000);
    expect(mockAudio.recorder!.record).toHaveBeenCalledTimes(1);

    await act(async () => uploads[1].accept());
    expect(await screen.findByText("Aula enviada")).toBeTruthy();
    expect(screen.getByLabelText(/Na fila: etapa atual/)).toBeTruthy();
    expect(mockPrevent.blocked).toBe(false);
    await press("Voltar para a IA");
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia");
  });

  test("depois do envio, acompanhar o processamento abre a tela da gravação", async () => {
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].accept());
    expect(await screen.findByText("Aula enviada")).toBeTruthy();
    await press("Acompanhar o processamento");
    // Troca a tela de gravar pela da gravação: Voltar não leva de volta ao microfone.
    expect(mockRouter.replace).toHaveBeenCalledWith("/ia/gravar/r1");
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
  });

  test("resposta do envio perdida: confere no servidor e não envia de novo", async () => {
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].acceptButLose());
    expect(await screen.findByText("Aula enviada")).toBeTruthy();
    expect(uploads).toHaveLength(1);
  });

  test("o servidor recebeu depois da conferência: tentar de novo descobre pelo 409 das notas e não reenvia", async () => {
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].fail(network()));
    await elapse(2000);
    expect(await screen.findByText("O envio falhou")).toBeTruthy();
    setStatus("r1", "queued");
    await press("Tentar de novo");
    expect(await screen.findByText("Aula enviada")).toBeTruthy();
    expect(uploads).toHaveLength(1);
  });

  test("409 no envio: já enviada vira sucesso; fila cheia explica e guarda o áudio", async () => {
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].fail(new ApiError(409, "Você já tem pedidos demais na fila.")));
    expect(await screen.findByText(/pedidos demais na fila/)).toBeTruthy();
    await press("Tentar de novo");
    await waitFor(() => expect(uploads).toHaveLength(2));
    setStatus("r1", "transcribing");
    await act(async () => uploads[1].fail(new ApiError(409, "O áudio desta gravação já foi enviado")));
    expect(await screen.findByText("Aula enviada")).toBeTruthy();
  });

  test.each([
    [413, /passou de 40 MB/],
    [415, /formato do áudio/],
    [422, /recusou a duração/],
  ])("test_413_415_422_show_specific_messages (%i)", async (status, text) => {
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].fail(new ApiError(status, "texto cru do servidor")));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText("texto cru do servidor")).toBeNull();
  });

  test("cota estourada no envio diz quando renova, no fuso do perfil", async () => {
    await startRecording();
    await stopAndSend();
    await act(async () =>
      uploads[0].fail(
        new ApiError(429, "x", false, {
          code: "quota_exceeded", which: "monthly_recording_minutes", used: 590, limit: 600, resets_at: "2027-01-01T03:00:00Z",
        }),
      ),
    );
    expect(await screen.findByText(/590 de 600 minutos de gravação deste mês.*01\/01\/2027 às 00:00/)).toBeTruthy();
  });

  test("aceite retirado no meio: aceita ali mesmo e reenvia sem perder o áudio", async () => {
    await startRecording();
    await stopAndSend();
    consent = makeConsent({ accepted: false });
    await act(async () => uploads[0].fail(new ApiError(403, "x", false, { code: "consent_required" })));
    expect(await screen.findByRole("button", { name: "Aceitar e continuar" })).toBeTruthy();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();

    await press("Aceitar e continuar");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Aceitar e continuar" })).toBeNull());
    await press("Tentar de novo");
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(parts(uploads[1])).toEqual(parts(uploads[0]));
  });

  test("test_audio_upload_renews_token_first", async () => {
    await startRecording();
    await stopAndSend();
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(refreshMock.mock.invocationCallOrder[0]).toBeLessThan(uploadMock.mock.invocationCallOrder[0]);
  });

  /** JWT de mentira (só o miolo é lido), com o `exp` a `ms` de agora. */
  const storeAccessToken = (claims: object) => {
    const payload = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    mockStoredTokens = JSON.stringify({ access: `cabecalho.${payload}.assinatura`, refresh: "r" });
  };
  const expIn = (ms: number) => ({ sub: "u1", typ: "access", exp: Math.floor((Date.now() + ms) / 1000) });

  test("token com mais de 5 minutos de vida: envia sem gastar o refresh token", async () => {
    await startRecording();
    storeAccessToken(expIn(6 * MIN));
    await stopAndSend();
    expect(uploads).toHaveLength(1);
    expect(refreshMock).not.toHaveBeenCalled();
  });

  test.each([
    ["perto de vencer", () => storeAccessToken(expIn(4 * MIN))],
    ["vencido", () => storeAccessToken(expIn(-MIN))],
    ["sem exp", () => storeAccessToken({ sub: "u1" })],
    ["ilegível", () => void (mockStoredTokens = JSON.stringify({ access: "nao-e-jwt", refresh: "r" }))],
  ])("token %s: renova antes do envio", async (_name, store) => {
    await startRecording();
    store();
    await stopAndSend();
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(refreshMock.mock.invocationCallOrder[0]).toBeLessThan(uploadMock.mock.invocationCallOrder[0]);
  });

  test("renovação sem rede: o envio segue e, se falhar, o áudio continua para tentar de novo", async () => {
    refreshMock.mockRejectedValueOnce(network());
    await startRecording();
    await stopAndSend();
    await act(async () => uploads[0].fail(new ApiError(500, "Erro 500")));
    expect(await screen.findByText("O envio falhou")).toBeTruthy();
    expect(mockDisk.deleted).toEqual([]);
    await press("Tentar de novo");
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(parts(uploads[1])).toEqual(parts(uploads[0]));
  });

  test("renovação que nunca responde não prende o envio", async () => {
    refreshMock.mockImplementationOnce(() => new Promise(() => {}));
    await startRecording();
    await press("Parar e enviar");
    await elapse(21_000);
    await waitFor(() => expect(uploads).toHaveLength(1));
  });

  test("arquivo acima de 40 MiB não é enviado", async () => {
    await startRecording();
    // Só passa do teto ao fechar o arquivo: antes disso a gravação pararia sozinha.
    const stop = mockAudio.recorder!.stop.getMockImplementation()!;
    mockAudio.recorder!.stop.mockImplementation(async () => {
      mockAudio.fileSize = MAX_AUDIO_BYTES + 1;
      await stop();
    });
    await press("Parar e enviar");
    expect(await screen.findByText(/passou de 40 MB e não pode ser enviado/)).toBeTruthy();
    expect(mockDisk.deleted).toEqual([AUDIO]);
    expect(log).toEqual([]);
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("perto de 40 MiB a gravação para sozinha e é enviada", async () => {
    await startRecording();
    mockAudio.fileSize = MAX_AUDIO_BYTES - 1000;
    await elapse(600);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(screen.getByText(/chegou ao tamanho máximo/)).toBeTruthy();
  });

  test("aviso aos 110 minutos e parada automática aos 120, com a duração no limite", async () => {
    await startRecording();
    await jump(109 * MIN);
    expect(screen.queryByText(/para sozinha aos 120 minutos/)).toBeNull();
    await jump(1 * MIN);
    expect(screen.getByText(/para sozinha aos 120 minutos/)).toBeTruthy();
    await jump(10 * MIN);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(parts(uploads[0])[1]).toEqual(["duration_ms", String(MAX_DURATION_MS)]);
  });

  test("passar dos minutos que restam na cota avisa durante a aula", async () => {
    await startRecording({ minutesLeft: 10 });
    await jump(9 * MIN);
    expect(screen.queryByText(/minutos que restavam/)).toBeNull();
    await jump(2 * MIN);
    expect(screen.getByText(/passou dos 10 minutos que restavam/)).toBeTruthy();
  });

  test("test_screen_stays_awake_while_recording_and_background_warning_is_shown", async () => {
    await startRecording();
    expect(activateKeepAwakeAsync).toHaveBeenCalled();
    expect(screen.getByText(/Se você sair do app ou bloquear a tela, a gravação pausa/)).toBeTruthy();
    expect(deactivateKeepAwake).not.toHaveBeenCalled();
    await stopAndSend();
    expect(deactivateKeepAwake).not.toHaveBeenCalled(); // o envio também precisa do app aberto
    await act(async () => uploads[0].accept());
    await screen.findByText("Aula enviada");
    expect(deactivateKeepAwake).toHaveBeenCalled();
  });

  test("na web o aviso não fala em pausa: a gravação segue com a aba aberta", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    await startRecording();
    expect(screen.queryByText(/a gravação pausa/)).toBeNull();
    expect(screen.getByText(/Não feche nem recarregue esta aba/)).toBeTruthy();
  });

  test("interrompida pelo sistema: a tela lê o estado real, avisa do trecho perdido e deixa retomar", async () => {
    let handler: (s: string) => void = () => {};
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, h: typeof handler) => {
      handler = h;
      return { remove: jest.fn() };
    }) as never);
    await startRecording();
    await elapse(10_000);
    await act(async () => {
      handler("background");
      mockAudio.recorder!.systemPause();
      jest.setSystemTime(Date.now() + 60_000);
      handler("active");
    });
    expect(screen.getByText("Pausada")).toBeTruthy();
    expect(screen.queryByText("Gravando")).toBeNull();
    expect(screen.getByText(/Esse trecho da aula não foi gravado/)).toBeTruthy();
    expect(screen.getByText("00:10")).toBeTruthy();

    // O módulo retoma sozinho ao voltar ao app: a tela acompanha.
    mockAudio.recorder!.systemResume();
    await elapse(600);
    expect(screen.getByText("Gravando")).toBeTruthy();
    expect(screen.getByText(/Esse trecho da aula não foi gravado/)).toBeTruthy();

    // A pausa que o aluno pediu não é desfeita nem vira interrupção.
    await press("Pausar");
    await elapse(2000);
    expect(screen.getByText("Pausada")).toBeTruthy();
  });

  test("saiu e voltou com o gravador já retomado: a falha na gravação é avisada mesmo assim", async () => {
    let handler: (s: string) => void = () => {};
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, h: typeof handler) => {
      handler = h;
      return { remove: jest.fn() };
    }) as never);
    await startRecording();
    await act(async () => {
      handler("inactive"); // central de controle: não pausa nada
      handler("active");
    });
    expect(screen.queryByText(/Esse trecho da aula não foi gravado/)).toBeNull();
    await act(async () => {
      handler("background");
      handler("active");
    });
    expect(screen.getByText("Gravando")).toBeTruthy();
    expect(screen.getByText(/Esse trecho da aula não foi gravado/)).toBeTruthy();
  });

  const expectLost = async () => {
    expect(await screen.findByText(/a gravação e o áudio se perdeu/)).toBeTruthy();
    expect(screen.queryByText("Aula enviada")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(mockDisk.files.has(AUDIO)).toBe(false);
  };

  test.each([
    ["iOS, serviço de mídia reiniciado e gravador preparado de novo", "systemReset"],
    ["iOS, serviço de mídia reiniciado sem conseguir preparar", "systemResetFailed"],
  ] as const)("áudio perdido (%s): diz a verdade e só oferece descartar", async (_name, event) => {
    await startRecording();
    await elapse(60_000);
    await act(async () => mockAudio.recorder![event]());
    await expectLost();
    await elapse(3000);
    expect(uploads).toHaveLength(0);
    await press("Cancelar gravação");
    await press("Descartar gravação");
    await waitFor(() => expect(log).toEqual(["delete"]));
  });

  test("áudio perdido (Android, o stop falhou e só o aviso conta): não envia o arquivo quebrado", async () => {
    mockAudio.stopFails = true;
    await startRecording();
    await elapse(60_000);
    await press("Parar e enviar");
    await expectLost();
    await elapse(3000);
    expect(uploads).toHaveLength(0);
    expect(log).toEqual([]);
  });

  test("o aviso de falha chega com o envio já em curso: aborta e não vira enviada", async () => {
    mockAudio.stopFails = true;
    mockAudio.eventDelay = 10_000;
    await startRecording();
    await press("Parar e enviar");
    await elapse(5_000);
    expect(uploads).toHaveLength(1);
    await elapse(6_000);
    expect(uploads[0].signal.aborted).toBe(true);
    await expectLost();
  });

  test("arquivo de zero byte é áudio perdido", async () => {
    await startRecording();
    mockAudio.fileSize = 0;
    await press("Parar e enviar");
    await expectLost();
    expect(uploads).toHaveLength(0);
  });

  describe("desmontar a tela", () => {
    const lastMode = () => setAudioModeAsync.mock.calls.at(-1)?.[0];

    test.each(["gravando", "pausada"])("%s: solta o microfone, volta o modo de áudio e apaga o arquivo", async (when) => {
      const view = await startRecording();
      if (when === "pausada") await press("Pausar");
      await view.unmount();
      await elapse(100);
      expect(mockAudio.recorder!.phase).toBe("stopped");
      expect(lastMode()).toMatchObject({ allowsRecording: false });
      expect(mockDisk.files.has(AUDIO)).toBe(false);
      await elapse(5000);
      expect(uploads).toHaveLength(0);
    });

    test("com o microfone ainda abrindo: não começa a gravar depois", async () => {
      let open!: () => void;
      mockAudio.prepareGate = new Promise<void>((resolve) => (open = resolve));
      handOffRecording({ id: "r1", subjectName: "Probabilidade", minutesLeft: null });
      const view = await renderScreen(<RecordingNowScreen />);
      await elapse(100);
      const recorder = mockAudio.recorder!;
      expect(recorder.prepareToRecordAsync).toHaveBeenCalled();
      await view.unmount();
      open();
      await elapse(100);
      expect(recorder.record).not.toHaveBeenCalled();
      expect(recorder.phase).toBe("stopped");
      expect(lastMode()).toMatchObject({ allowsRecording: false });
      expect(mockDisk.files.has(AUDIO)).toBe(false);
    });

    test("na web, preparado e não gravando, passa por gravar para poder fechar o microfone", async () => {
      jest.replaceProperty(Platform, "OS", "web");
      let open!: () => void;
      mockAudio.prepareGate = new Promise<void>((resolve) => (open = resolve));
      handOffRecording({ id: "r1", subjectName: "Probabilidade", minutesLeft: null });
      const view = await renderScreen(<RecordingNowScreen />);
      await elapse(100);
      await view.unmount();
      open();
      await elapse(100);
      expect(mockAudio.recorder!.record).toHaveBeenCalledTimes(1);
      expect(mockAudio.recorder!.phase).toBe("stopped");
    });

    test("com envio em curso: aborta", async () => {
      const view = await startRecording();
      await stopAndSend();
      await view.unmount();
      await elapse(100);
      expect(uploads[0].signal.aborted).toBe(true);
      expect(mockDisk.files.has(AUDIO)).toBe(false);
    });

    test("efeito montado duas vezes (StrictMode): grava uma vez só e segue gravando", async () => {
      stored.r1 = recording({ id: "r1" });
      handOffRecording({ id: "r1", subjectName: "Probabilidade", minutesLeft: null });
      // O React só repete os efeitos de uma subárvore inserida: por isso a tela entra um render depois.
      function Later() {
        const [shown, setShown] = useState(false);
        useEffect(() => setShown(true), []);
        return shown ? (
          <StrictMode>
            <RecordingNowScreen />
          </StrictMode>
        ) : null;
      }
      await renderScreen(<Later />);
      expect(await screen.findByText("Gravando")).toBeTruthy();
      await elapse(5000);
      expect(screen.getByText("Gravando")).toBeTruthy();
      expect(mockAudio.recorder!.phase).toBe("recording");
      expect(mockAudio.recorder!.record).toHaveBeenCalledTimes(1);
      expect(lastMode()).toMatchObject({ allowsRecording: true });
      // Prova que o efeito rodou mesmo duas vezes: a limpeza do meio passou pelo modo de áudio.
      expect(setAudioModeAsync.mock.calls.some(([m]) => m.allowsRecording === false)).toBe(true);
    });
  });

  test("conexão morta nas notas ou na conferência não prende a tela em Enviando", async () => {
    await startRecording();
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path.startsWith("/recordings/") ? new Promise(() => {}) : real(path, init),
    );
    await press("Parar e enviar");
    await elapse(40_000);
    expect(screen.getByText("O envio falhou")).toBeTruthy();
    expect(screen.getByText(/Sem conexão com a internet/)).toBeTruthy();

    apiMock.mockImplementation(real);
    await press("Tentar de novo");
    await waitFor(() => expect(uploads).toHaveLength(1));
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path.startsWith("/recordings/") ? new Promise(() => {}) : real(path, init),
    );
    await act(async () => uploads[0].fail(network()));
    await elapse(60_000);
    expect(screen.getByText("O envio falhou")).toBeTruthy();
    expect(button("Tentar de novo")).toBeTruthy();
  });

  test("microfone que não abre: explica e deixa tentar de novo", async () => {
    mockAudio.prepareError = new Error("ocupado");
    handOffRecording({ id: "r1", subjectName: "Probabilidade", minutesLeft: null });
    await renderScreen(<RecordingNowScreen />);
    expect(await screen.findByText(/Não foi possível abrir o microfone/)).toBeTruthy();
    expect(screen.queryByText("Gravando")).toBeNull();
    mockAudio.prepareError = null;
    await press("Tentar gravar");
    expect(await screen.findByText("Gravando")).toBeTruthy();
  });

  test("test_notes_are_sent_with_recording", async () => {
    await startRecording();
    await elapse(65_000);
    await fireEvent.changeText(screen.getByLabelText("Nota da aula"), "Cai na prova: <b>Bayes</b>");
    await press("Adicionar nota");
    expect(screen.getByText("Cai na prova: <b>Bayes</b>")).toBeTruthy();
    expect(screen.getByLabelText("Nota da aula").props.value).toBe("");
    expect(screen.getByLabelText("Nota da aula").props.maxLength).toBe(200);
    await fireEvent.changeText(screen.getByLabelText("Nota da aula"), "errada");
    await press("Adicionar nota");
    await press("Remover nota: errada");
    // Texto digitado e ainda não adicionado também vai: parar a gravação não o joga fora.
    await fireEvent.changeText(screen.getByLabelText("Nota da aula"), "última");
    await elapse(5_000);
    await stopAndSend();
    // Antes do áudio: depois dele o servidor trava as notas.
    expect(log).toEqual(["notes", "audio"]);
    const [sent] = notesSent;
    expect(sent.map((n) => n.text)).toEqual(["Cai na prova: <b>Bayes</b>", "última"]);
    expect(sent[0].t_ms).toBeGreaterThanOrEqual(64_000);
    expect(sent[0].t_ms).toBeLessThanOrEqual(66_500);
    expect(sent[1].t_ms).toBeGreaterThanOrEqual(sent[0].t_ms);
  });
});

test("ProcessingSteps diz cada etapa em texto, não só na cor", async () => {
  await renderScreen(<ProcessingSteps status="summarizing" />);
  expect(screen.getByLabelText("Na fila: concluída")).toBeTruthy();
  expect(screen.getByLabelText("Transcrevendo: concluída")).toBeTruthy();
  expect(screen.getByLabelText("Resumindo: etapa atual")).toBeTruthy();
  expect(screen.getByLabelText("Pronta para conferir: a fazer")).toBeTruthy();
});
