import { Users } from "lucide-react-native";

import { EmptyState } from "@/ui/EmptyState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function ComunidadesScreen() {
  return (
    <Screen>
      <Text variant="title">Comunidades</Text>
      <EmptyState icon={Users} title="Em construção" message="Aqui vão ficar suas comunidades e canais de conversa." />
    </Screen>
  );
}
