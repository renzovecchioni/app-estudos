export { TabStack as default } from "@/ui/TabStack";

/**
 * O hub é a base da pilha: quem abre uma tela da IA por outra aba (com `withAnchor`) ainda chega a ele
 * por Voltar ou tocando na aba. Precisa morar aqui: o roteador lê este export do arquivo da rota.
 */
export const unstable_settings = { initialRouteName: "index" };
