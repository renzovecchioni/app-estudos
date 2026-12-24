import type { CommunityOut, Me, Role } from "@/api/types";
import {
  canAdminister,
  canBanMember,
  canChangeRole,
  canConfigure,
  canDeleteChannel,
  canDeleteCommunity,
  canDeleteMessage,
  canEditCommunity,
  canInviteMembers,
  canRemoveMember,
  canUnban,
  entryAction,
  readOnlyReason,
  roleChoices,
} from "@/features/comunidades/permissions";

// Espelha `apps/api/src/estudos/modules/communities/policy.py`: as mesmas tabelas, uma por função.

const ROLES: Role[] = ["admin", "moderator", "member"];

const adult = {
  is_restricted_minor: false,
  username: "ana",
  birth_date: "2000-01-01",
} as Me;
const minor = { is_restricted_minor: true, username: "teo", birth_date: "2012-01-01" } as Me;
const noUsername = { ...adult, username: null } as Me;

const community = (over: Partial<CommunityOut> = {}) => ({
  visibility: "public" as const,
  join_policy: "open" as const,
  my_status: null,
  my_role: null,
  ...over,
});

describe("remover e banir (can_remove_member)", () => {
  test.each([
    // ator, alvo, pode
    ["admin", "admin", true],
    ["admin", "moderator", true],
    ["admin", "member", true],
    ["moderator", "admin", false],
    ["moderator", "moderator", false],
    ["moderator", "member", true],
    ["member", "admin", false],
    ["member", "moderator", false],
    ["member", "member", false],
  ] as [Role, Role, boolean][])("%s sobre %s: %s", (actor, target, allowed) => {
    expect(canRemoveMember(actor, target, false)).toBe(allowed);
    expect(canBanMember(actor, target, false)).toBe(allowed);
  });

  test("ninguém remove nem bane a si mesmo; sem papel, nada", () => {
    for (const role of ROLES) {
      expect(canRemoveMember(role, role, true)).toBe(false);
      expect(canBanMember(role, role, true)).toBe(false);
    }
    expect(canRemoveMember(null, "member", false)).toBe(false);
  });
});

describe("apagar mensagem (_get_deletable_message)", () => {
  test.each([
    // papel, é o autor, pode
    ["admin", false, true],
    ["moderator", false, true],
    ["member", false, false],
    [null, false, false],
    ["admin", true, true],
    ["moderator", true, true],
    ["member", true, true],
    [null, true, true], // saiu, mas ainda lê o canal de uma pública
  ] as [Role | null, boolean, boolean][])("%s, autor %s: %s", (role, isAuthor, allowed) => {
    expect(canDeleteMessage(role, isAuthor)).toBe(allowed);
  });
});

describe("mudar papel (can_change_role)", () => {
  test("só admin, nunca o próprio", () => {
    expect(canChangeRole("admin", false)).toBe(true);
    expect(canChangeRole("admin", true)).toBe(false);
    expect(canChangeRole("moderator", false)).toBe(false);
    expect(canChangeRole("member", false)).toBe(false);
    expect(canChangeRole(null, false)).toBe(false);
  });

  test("oferece os outros dois papéis", () => {
    expect(roleChoices("member")).toEqual(["admin", "moderator"]);
    expect(roleChoices("admin")).toEqual(["moderator", "member"]);
    expect(roleChoices("moderator")).toEqual(["admin", "member"]);
  });
});

describe("convidar e configurar", () => {
  test("moderador e admin convidam; member e visitante não", () => {
    expect(canInviteMembers("admin", "public", adult)).toBe(true);
    expect(canInviteMembers("moderator", "private", adult)).toBe(true);
    expect(canInviteMembers("member", "private", adult)).toBe(false);
    expect(canInviteMembers(null, "public", adult)).toBe(false);
  });

  test("menor restrito só convida em comunidade privada", () => {
    expect(canInviteMembers("admin", "public", minor)).toBe(false);
    expect(canInviteMembers("moderator", "public", minor)).toBe(false);
    expect(canInviteMembers("admin", "private", minor)).toBe(true);
  });

  test("sem o perfil carregado ninguém convida", () => {
    expect(canInviteMembers("admin", "private", undefined)).toBe(false);
  });

  test("configurar: moderador e admin", () => {
    expect(canConfigure("admin")).toBe(true);
    expect(canConfigure("moderator")).toBe(true);
    expect(canConfigure("member")).toBe(false);
    expect(canConfigure(null)).toBe(false);
  });
});

describe("administrar (can_administer): o que só o admin faz", () => {
  test.each([
    // papel, pode
    ["admin", true],
    ["moderator", false],
    ["member", false],
    [null, false],
  ] as [Role | null, boolean][])("%s: %s", (role, allowed) => {
    expect(canAdminister(role)).toBe(allowed);
    // Editar a comunidade, apagá-la, apagar canal e desbanir usam a mesma regra da API.
    expect(canEditCommunity(role)).toBe(allowed);
    expect(canDeleteCommunity(role)).toBe(allowed);
    expect(canDeleteChannel(role)).toBe(allowed);
    expect(canUnban(role)).toBe(allowed);
  });

  test("nada que o admin faz e o moderador não, vira controle do moderador", () => {
    for (const fn of [canEditCommunity, canDeleteCommunity, canDeleteChannel, canUnban]) {
      expect(fn("moderator")).toBe(false);
    }
    // O que o moderador faz (convidar, pedidos, canais) é `canConfigure`.
    expect(canConfigure("moderator")).toBe(true);
  });
});

describe("botão de entrada (can_join)", () => {
  test("pública aberta: Entrar; com aprovação: Pedir; só para quem participa da Rede", () => {
    expect(entryAction(community(), adult)).toBe("join");
    expect(entryAction(community({ join_policy: "approval" }), adult)).toBe("request");
    expect(entryAction(community(), minor)).toBeNull();
    expect(entryAction(community(), noUsername)).toBeNull();
    expect(entryAction(community(), undefined)).toBeNull();
  });

  test("privada: ninguém entra por conta própria", () => {
    expect(entryAction(community({ visibility: "private", join_policy: "invite" }), adult)).toBeNull();
  });

  test("pedido pendente e membro ativo vêm do vínculo, sem depender do perfil", () => {
    expect(entryAction(community({ my_status: "pending", join_policy: "approval" }), undefined)).toBe("pending");
    expect(entryAction(community({ my_status: "active", my_role: "member" }), undefined)).toBe("leave");
    // O vínculo ativo vale mesmo em comunidade privada e para menor restrito.
    expect(entryAction(community({ visibility: "private", my_status: "active", my_role: "admin" }), minor)).toBe("leave");
  });
});

describe("readOnlyReason (can_write_channel de um canal que já se lê)", () => {
  test.each([
    ["public", "active", adult, true],
    ["public", "active", noUsername, false],
    ["public", "active", minor, false],
    ["public", "pending", adult, false],
    ["public", null, adult, false],
    ["private", "active", adult, true],
    ["private", "active", noUsername, true],
    ["private", "active", minor, true],
  ] as const)("%s, %s", (visibility, my_status, who, writes) => {
    expect(readOnlyReason(community({ visibility, my_status }), who) === null).toBe(writes);
  });
});
