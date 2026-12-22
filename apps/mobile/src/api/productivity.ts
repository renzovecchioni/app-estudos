import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./client";
import type { Me, ProfilePatch } from "./types";

export const productivityKeys = {
  me: ["me"] as const,
};

export const useMe = () =>
  useQuery({ queryKey: productivityKeys.me, queryFn: () => api<Me>("/me") });

/** Só os campos enviados mudam; `null` limpa. Ao salvar, o perfil em cache é substituído. */
export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ProfilePatch) => api<Me>("/me", { method: "PATCH", body: patch }),
    onSuccess: (me) => queryClient.setQueryData(productivityKeys.me, me),
  });
}
