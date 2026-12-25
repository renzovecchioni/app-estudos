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

export type AdminErrorContext = "invite" | "revoke" | "channel" | "request" | "leave";

/**
 * Erro das ações de administração em português. O servidor manda os textos sem acento; os 409 e o 404
 * que a tela sabe explicar viram texto com acento, e o resto vem de `socialErrorMessage`. O 404 do
 * convite é o mesmo para qualquer alvo recusado (inexistente, bloqueado, já membro...): o texto
 * também não diz qual foi o motivo.
 */
export function adminErrorMessage(error: unknown, context?: AdminErrorContext): string {
  if (error instanceof ApiError) {
    if (context === "invite") {
      if (error.status === 404) return "Não foi possível convidar esse usuário";
      const pending = /ja tem (\d+) convites/i.exec(error.message);
      if (error.status === 409 && pending) {
        return `Esta comunidade já tem ${pending[1]} convites sem resposta. Revogue algum ou espere as respostas para convidar mais.`;
      }
    }
    if (context === "revoke" && error.status === 404) return "Este convite já foi respondido ou cancelado.";
    if (context === "request" && error.status === 404) return "Este pedido já foi respondido.";
    if (context === "leave" && error.status === 409 && /transfira a administracao/i.test(error.message)) {
      return "Transfira a administração ou apague a comunidade.";
    }
    if (context === "channel" && error.status === 409) {
      const limit = /limite de (\d+) canais/i.exec(error.message);
      if (limit) {
        return `A comunidade já tem ${limit[1]} canais, o máximo permitido. Apague um para criar outro.`;
      }
      if (/ja existe um canal/i.test(error.message)) return "Já existe um canal com este nome.";
      if (/pelo menos um canal/i.test(error.message)) return "A comunidade precisa de pelo menos um canal.";
      if (/ja e privado/i.test(error.message)) {
        return "O canal já é privado: adicione ou remova pessoas uma a uma.";
      }
    }
  }
  return socialErrorMessage(error);
}
