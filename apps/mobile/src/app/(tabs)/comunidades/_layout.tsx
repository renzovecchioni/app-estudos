export { TabStack as default } from "@/ui/TabStack";

/**
 * A lista é a base da pilha: quem abre uma comunidade por outra aba (com `withAnchor`) ainda chega a
 * ela por Voltar ou tocando na aba. Precisa morar aqui: o roteador lê este export do arquivo da rota.
 */
export const unstable_settings = { initialRouteName: "index" };
