import type { Href } from "expo-router";

/**
 * Destinos das Comunidades. As telas chegam nas próximas tarefas da Fase 5, então os caminhos são
 * texto simples: quando todas existirem, o `as Href` pode sair, como em `features/rede/routes.ts`.
 */
const href = (path: string) => path as Href;
const enc = encodeURIComponent;

export const communitiesHref = () => href("/comunidades");
export const newCommunityHref = () => href("/comunidades/nova");
export const invitationsHref = () => href("/comunidades/convites");
export const discoverHref = () => href("/comunidades/descobrir");
export const communityHref = (id: string) => href(`/comunidades/${enc(id)}`);
export const membersHref = (id: string) => href(`/comunidades/${enc(id)}/membros`);
export const adminHref = (id: string) => href(`/comunidades/${enc(id)}/configurar`);
export const channelHref = (id: string, channelId: string) =>
  href(`/comunidades/${enc(id)}/canal/${enc(channelId)}`);
