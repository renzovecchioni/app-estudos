import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import * as WebBrowser from "expo-web-browser";

import { absoluteUrl, api, uploadWithProgress } from "./client";
import type { Flashcard, Material, MaterialKind } from "./types";

function query(params: Record<string, string | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v!)}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

export const useMaterials = (
  subjectId: string,
  opts: { q?: string; kind?: MaterialKind; enabled?: boolean } = {},
) =>
  useQuery({
    queryKey: ["materials", subjectId, opts.kind ?? null, opts.q ?? ""],
    queryFn: () =>
      api<Material[]>(`/materials${query({ subject_id: subjectId, kind: opts.kind, q: opts.q })}`),
    enabled: opts.enabled ?? true,
  });

export const useFlashcards = (subjectId: string, q = "", enabled = true) =>
  useQuery({
    queryKey: ["flashcards", subjectId, q],
    queryFn: () => api<Flashcard[]>(`/flashcards${query({ subject_id: subjectId, q })}`),
    enabled,
  });

type MaterialBody =
  | { subject_id: string; kind: "note"; title: string; body: string }
  | { subject_id: string; kind: "link"; title: string; url: string }
  | { subject_id: string; kind: "pdf" | "image"; title: string; file_id: string };

export function useCreateMaterial() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MaterialBody) => api<Material>("/materials", { method: "POST", body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["materials"] }),
  });
}

export function useDeleteMaterial() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/materials/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["materials"] }),
  });
}

export function useCreateFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { subject_id: string; front: string; back: string }) =>
      api<Flashcard>("/flashcards", { method: "POST", body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["flashcards"] }),
  });
}

export function useDeleteFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/flashcards/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["flashcards"] }),
  });
}

export type UploadedFile = { id: string; mime: string; size_bytes: number };

/** Envia um arquivo (`toFormData`). Nunca por `api()`: o `fetch` do Expo recusa a parte `{ uri }` no aparelho. */
export const useUploadFile = () =>
  useMutation({
    mutationFn: (body: FormData) => uploadWithProgress<UploadedFile>("/files", body),
  });

/** Apaga um arquivo enviado e ainda sem uso (204; 404 uniforme; 409 se já estiver em uso). */
export const useDeleteFile = () =>
  useMutation({
    mutationFn: (id: string) => api<void>(`/files/${encodeURIComponent(id)}`, { method: "DELETE" }),
  });

/** Pede um link assinado de 5 minutos e abre o arquivo no navegador do aparelho. */
export const useOpenFile = () =>
  useMutation({
    mutationFn: async (fileId: string) => {
      const link = await api<{ path: string; expires_in: number }>(`/files/${fileId}/link`);
      await WebBrowser.openBrowserAsync(absoluteUrl(link.path));
    },
  });
