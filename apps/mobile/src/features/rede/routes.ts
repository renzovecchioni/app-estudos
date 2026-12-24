import type { Href } from "expo-router";

/**
 * Destinos da Rede. Todas as rotas existem, então os hrefs são tipados (`typedRoutes`): uma rota
 * renomeada ou apagada deixa de compilar aqui em vez de falhar na navegação.
 */
export const searchHref = (): Href => "/rede/busca";
export const newPostHref = (): Href => "/rede/novo";
export const postHref = (id: string): Href => `/rede/post/${encodeURIComponent(id)}`;
export const profileHref = (username: string): Href => `/rede/perfil/${encodeURIComponent(username)}`;
export const requestsHref = (): Href => "/rede/pedidos";
