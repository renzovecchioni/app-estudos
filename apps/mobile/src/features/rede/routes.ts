import type { Href } from "expo-router";

/**
 * Destinos da Rede. Todas as rotas existem, então os hrefs são tipados (`typedRoutes`): uma rota
 * renomeada ou apagada deixa de compilar aqui em vez de falhar na navegação.
 */
export const searchHref = (): Href => "/rede/busca";
export const newPostHref = (): Href => "/rede/novo";
/** Compositor aberto a partir de uma resposta da IA (aba IA): o texto vem de `features/ia/aiShare`. */
export const newAiPostHref = (aiMessageId: string): Href => `/rede/novo?aiMessageId=${encodeURIComponent(aiMessageId)}`;
export const postHref = (id: string): Href => `/rede/post/${encodeURIComponent(id)}`;
export const profileHref = (username: string): Href => `/rede/perfil/${encodeURIComponent(username)}`;
export const requestsHref = (): Href => "/rede/pedidos";
