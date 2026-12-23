import type { Me } from "@/api/types";

/** Publicar, comentar e seguir exigem maior de idade com data de nascimento e um `username`. */
export const canParticipate = (me: Me): boolean => !me.is_restricted_minor && !!me.username;

/** Publicar também exige perfil que não seja privado. */
export const canPublish = (me: Me): boolean => canParticipate(me) && me.profile_visibility !== "private";
