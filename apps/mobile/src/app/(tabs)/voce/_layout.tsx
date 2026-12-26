export { TabStack as default } from "@/ui/TabStack";

/**
 * O perfil é a base da pilha: quem abre uma tela da aba Você por outra aba (com `withAnchor`, ex.: "Editar
 * perfil" no aviso da aba IA) ainda chega a ele por Voltar ou tocando na aba. Precisa morar aqui: o roteador
 * lê este export do arquivo da rota.
 */
export const unstable_settings = { initialRouteName: "index" };
