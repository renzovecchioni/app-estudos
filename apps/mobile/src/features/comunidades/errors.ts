import { ApiError } from "@/api/client";
import { socialErrorMessage } from "@/api/social";

/**
 * Erro de `POST /communities` em português. Os dois tetos do 409 (`communities/service.py`) viram
 * texto com acento e dizem o que fazer; o resto vem de `socialErrorMessage`, que nunca devolve
 * JSON nem pilha.
 */
export function createCommunityErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    const owned = /criou (\d+) comunidades/i.exec(error.message);
    if (owned) {
      return `Você já criou ${owned[1]} comunidades, o máximo permitido. Apague uma para criar outra.`;
    }
    const joined = /limite de (\d+) comunidades/i.exec(error.message);
    if (joined) {
      return `Você já participa de ${joined[1]} comunidades, o máximo permitido. Saia de alguma para criar outra.`;
    }
  }
  return socialErrorMessage(error);
}
