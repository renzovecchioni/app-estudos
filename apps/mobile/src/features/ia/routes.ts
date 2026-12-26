import type { Href } from "expo-router";

/** Destinos da IA, tipados (`typedRoutes`) como em `features/comunidades/routes.ts`. */
export const hubHref = (): Href => "/ia";
export const tutorHref = (): Href => "/ia/tutor";
export const tutorChatHref = (id: string): Href => `/ia/tutor/${encodeURIComponent(id)}`;
export const privacyHref = (): Href => "/ia/privacidade";
export const createHref = (): Href => "/ia/criar";
export const generationHref = (id: string): Href => `/ia/criar/${encodeURIComponent(id)}`;
