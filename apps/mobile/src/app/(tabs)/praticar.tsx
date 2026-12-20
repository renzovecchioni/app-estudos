import { Text } from "react-native";

import { Screen } from "@/ui/Screen";
import { tokens } from "@/ui/tokens";

// Tela provisória: o conteúdo real entra na tarefa correspondente do plano.
export default function PraticarScreen() {
  return (
    <Screen>
      <Text style={{ fontFamily: tokens.font.title, fontSize: 32 }}>Praticar</Text>
    </Screen>
  );
}
