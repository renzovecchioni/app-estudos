import type { Href } from "expo-router";

/** Destinos das Comunidades, tipados (`typedRoutes`) como em `features/rede/routes.ts`. */
const enc = encodeURIComponent;

export const communitiesHref = (): Href => "/comunidades";
export const newCommunityHref = (): Href => "/comunidades/nova";
export const invitationsHref = (): Href => "/comunidades/convites";
export const discoverHref = (): Href => "/comunidades/descobrir";
export const communityHref = (id: string): Href => `/comunidades/${enc(id)}`;
export const membersHref = (id: string): Href => `/comunidades/${enc(id)}/membros`;
export const adminHref = (id: string): Href => `/comunidades/${enc(id)}/configurar`;
export const channelHref = (id: string, channelId: string): Href =>
  `/comunidades/${enc(id)}/canal/${enc(channelId)}`;
