import type { CommunityOut, CommunityVisibility, Me, Role } from "@/api/types";
import { canParticipate } from "@/lib/participation";

/**
 * O que as telas de uma comunidade oferecem a cada papel. Espelha `communities/policy.py` da API, que
 * é quem decide: aqui só se esconde o que ela recusaria. As duas telas (a da comunidade e a de
 * membros) usam estas funções, e o teste `comunidade-permissions.test.ts` as confere com a tabela.
 */

/** Convidar, aprovar pedidos e gerir canais: moderador e admin (`can_moderate`). */
export const canConfigure = (role: Role | null): boolean => role === "admin" || role === "moderator";

/**
 * O que só o administrador faz (`can_administer`): editar a comunidade, apagá-la, apagar canal e
 * desbanir. O moderador alcança o resto de `canConfigure`, não isto.
 */
export const canAdminister = (role: Role | null): boolean => role === "admin";
export const canEditCommunity = canAdminister;
export const canDeleteCommunity = canAdminister;
export const canDeleteChannel = canAdminister;
export const canUnban = canAdminister;

/**
 * Convidar por `username`. A API checa o convidado; para quem convida, vale a Definição: menor
 * restrito só convida em comunidade privada. Sem o perfil carregado, não se sabe: não mostra.
 */
export function canInviteMembers(
  role: Role | null,
  visibility: CommunityVisibility,
  me: Pick<Me, "is_restricted_minor"> | undefined,
): boolean {
  if (!me || !canConfigure(role)) return false;
  return visibility === "private" || !me.is_restricted_minor;
}

/** Remover (`can_remove_member`): admin alcança qualquer papel; moderador só `member`; ninguém a si mesmo. */
export function canRemoveMember(actor: Role | null, target: Role, isSelf: boolean): boolean {
  if (isSelf) return false;
  if (actor === "admin") return true;
  return actor === "moderator" && target === "member";
}

/** Banir segue a mesma regra de remover (`_expellable` serve aos dois). */
export const canBanMember = canRemoveMember;

/**
 * Apagar mensagem (`_get_deletable_message`): o autor a própria, sempre; moderador e admin qualquer
 * uma do canal que leem. `role` é o papel ATIVO.
 */
export const canDeleteMessage = (role: Role | null, isAuthor: boolean): boolean => isAuthor || canConfigure(role);

/** Mudar papel (`can_change_role`): só admin, nunca o próprio. O último admin (409) é a API que barra. */
export const canChangeRole = (actor: Role | null, isSelf: boolean): boolean => actor === "admin" && !isSelf;

const ALL_ROLES: Role[] = ["admin", "moderator", "member"];

/** Os papéis para onde a pessoa pode ir: todos menos o que ela já tem. */
export const roleChoices = (current: Role): Role[] => ALL_ROLES.filter((role) => role !== current);

export type EntryAction = "join" | "request" | "pending" | "leave" | null;

/**
 * O botão de estado do detalhe. O vínculo (`my_status`) vem da API; só entrar e pedir dependem do
 * perfil (`can_join`: pública, e a pessoa participa da Rede, o que exclui menor restrito).
 */
export function entryAction(
  community: Pick<CommunityOut, "visibility" | "join_policy" | "my_status" | "my_role">,
  me: Me | undefined,
): EntryAction {
  if (community.my_status === "active") return "leave";
  if (community.my_status === "pending") return "pending";
  if (community.visibility !== "public" || !me || !canParticipate(me)) return null;
  if (community.join_policy === "open") return "join";
  return community.join_policy === "approval" ? "request" : null;
}

/**
 * Por que a pessoa só lê, ou `null` se escreve e reage (`can_write_channel`): membro ativo que, em
 * comunidade pública, também participa da Rede. Vale para um canal que ela JÁ lê.
 */
export function readOnlyReason(
  community: Pick<CommunityOut, "visibility" | "my_status">,
  me: Me,
): string | null {
  if (community.my_status === "pending") {
    return "Seu pedido de entrada ainda não foi aceito. Por enquanto você só lê.";
  }
  if (community.my_status !== "active") {
    return "Entre na comunidade para enviar mensagens e reagir. Por enquanto você só lê.";
  }
  if (community.visibility === "private" || canParticipate(me)) return null;
  return me.username
    ? "Participar de comunidades públicas exige 18 anos ou mais, com data de nascimento informada no perfil."
    : "Escolha um nome de usuário no perfil para enviar mensagens e reagir.";
}
