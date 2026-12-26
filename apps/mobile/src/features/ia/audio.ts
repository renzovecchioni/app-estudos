import { AudioQuality, IOSOutputFormat, type RecordingOptions } from "expo-audio";
import { Platform } from "react-native";

import type { PickedFile } from "@/lib/upload";

/**
 * Gravação para fala: AAC mono, 16 kHz, 32 kbps (Opus/WebM na web). 120 min dão cerca de 27,5 MiB de
 * áudio, mais o índice do contêiner: cabe nos 40 MiB do servidor. O nome fixo faz cada gravação
 * sobrescrever a anterior no cache: o `expo-audio` não tem função para apagar o arquivo.
 */
export const RECORDING_OPTIONS = {
  extension: ".m4a",
  fileName: "aula",
  directory: "cache",
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: { mimeType: "audio/webm", bitsPerSecond: 32000 },
} satisfies RecordingOptions;

/** No celular sempre dá; na web depende do navegador (e de endereço seguro, que libera `mediaDevices`). */
export function isRecorderSupported(): boolean {
  if (Platform.OS !== "web") return true;
  return typeof MediaRecorder !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** O áudio local pronto para envio. `fileSize` é o do gravador: na web vale o tamanho real do blob. */
export async function loadAudio(uri: string, fileSize: number): Promise<PickedFile> {
  if (Platform.OS !== "web") return { uri, name: "aula.m4a", mimeType: "audio/mp4", size: fileSize };
  const blob = await (await fetch(uri)).blob();
  // Safari antigo não grava WebM e devolve MP4. O servidor decide pelos bytes, não pelo nome.
  const name = blob.type.includes("mp4") ? "aula.m4a" : "aula.webm";
  return { uri, name, mimeType: blob.type, file: new File([blob], name, { type: blob.type }), size: blob.size };
}

/** Solta o áudio da memória da página. No celular o arquivo de cache some na próxima gravação ou com o sistema. */
export function releaseAudio(uri: string): void {
  if (Platform.OS === "web") URL.revokeObjectURL(uri);
}
