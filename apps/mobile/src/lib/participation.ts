import type { Me } from "@/api/types";

/** Publicar, comentar e seguir exigem maior de idade com data de nascimento e um `username`. */
export const canParticipate = (me: Me): boolean => !me.is_restricted_minor && !!me.username;

/** Publicar também exige perfil que não seja privado. */
export const canPublish = (me: Me): boolean => canParticipate(me) && me.profile_visibility !== "private";

// Comunidades: espelham `communities/policy.py` da API, que é quem decide.

/** Criar comunidade pública exige participar da Rede; a privada qualquer pessoa cria. */
export const canCreatePublicCommunity = canParticipate;

/** Descobrir, ver sem ser membro e entrar em comunidades públicas também. */
export const canDiscover = canParticipate;

/** Imagem em canal e de comunidade: qualquer um que não seja menor restrito. */
export const canSendImage = (me: Me): boolean => !me.is_restricted_minor;

/** Por que foto e perfil público/só para seguidores ficam desabilitados (menor restrito ou sem data de nascimento). */
export const ADULT_ONLY_TEXT = "Disponível para maiores de 18 anos com data de nascimento informada";
