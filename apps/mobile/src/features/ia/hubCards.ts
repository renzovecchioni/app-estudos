import { FileText, GraduationCap, Mic, type LucideIcon } from "lucide-react-native";
import type { Href } from "expo-router";

import type { Colors } from "@/ui/theme";

export type HubCard = {
  key: "tutor" | "criar" | "gravar";
  title: string;
  description: string;
  /**
   * Rota que o cartão abre. `null` = a tela ainda não existe: o cartão fica desabilitado, com o motivo à
   * vista, em vez de virar um botão que não leva a lugar nenhum. Cada tarefa que criar a rota troca o
   * `null` pelo href (Tutor `/ia/tutor`, Criar materiais `/ia/criar`, Gravar aula `/ia/gravar`).
   */
  href: Href | null;
  Icon: LucideIcon;
  color: keyof Colors["pastel"];
};

export const HUB_CARDS: HubCard[] = [
  {
    key: "tutor",
    title: "Tutor IA",
    description: "Tire dúvidas, peça dicas e confira sua resolução por foto.",
    href: "/ia/tutor",
    Icon: GraduationCap,
    color: "blue",
  },
  {
    key: "criar",
    title: "Criar materiais",
    description: "Resumos, flashcards, mapas mentais, exercícios e simulados a partir do seu material.",
    href: "/ia/criar",
    Icon: FileText,
    color: "mint",
  },
  {
    key: "gravar",
    title: "Gravar aula",
    description: "Grave a aula, receba a transcrição e um resumo para conferir.",
    href: null,
    Icon: Mic,
    color: "pink",
  },
];
