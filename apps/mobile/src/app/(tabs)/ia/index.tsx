import { Sparkles } from "lucide-react-native";

import { EmptyState } from "@/ui/EmptyState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function IaScreen() {
  return (
    <Screen>
      <Text variant="title">IA</Text>
      <EmptyState icon={Sparkles} title="Em construção" message="Aqui vão ficar o tutor, a criação de materiais e a gravação de aulas." />
    </Screen>
  );
}
