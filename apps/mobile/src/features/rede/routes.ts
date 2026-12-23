import type { Href } from "expo-router";

/**
 * Destinos da Rede que ainda não têm tela (chegam nas Tasks 16 a 19). Com `typedRoutes`, o
 * `router.push` só aceita rotas que existem, então estes `Href` são convertidos à mão. Quando as
 * rotas existirem, a Task 19 troca cada função por um href tipado e remove os `as Href`.
 */
export const searchHref = (): Href => "/rede/busca" as Href;
export const newPostHref = (): Href => "/rede/novo" as Href;
export const postHref = (id: string): Href => `/rede/post/${encodeURIComponent(id)}` as Href;
export const profileHref = (username: string): Href => `/rede/perfil/${encodeURIComponent(username)}` as Href;
export const requestsHref = (): Href => "/rede/pedidos" as Href;
