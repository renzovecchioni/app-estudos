import { Newspaper } from "lucide-react-native";

import { EmptyState } from "@/ui/EmptyState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function RedeScreen() {
  return (
    <Screen>
      <Text variant="title">Rede</Text>
      <EmptyState icon={Newspaper} title="Em construção" message="Aqui vai ficar o feed de estudos, com publicações de colegas e comunidades." />
    </Screen>
  );
}
