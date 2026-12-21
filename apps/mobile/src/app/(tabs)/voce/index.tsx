import { useLogout } from "@/api/hooks";
import { HojeSection } from "@/features/hoje/HojeSection";
import { DesempenhoSection } from "@/features/voce/DesempenhoSection";
import { Button } from "@/ui/Button";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function VoceScreen() {
  const logout = useLogout();
  return (
    <Screen scroll>
      <Text variant="title">Você</Text>
      <Text variant="heading">Hoje</Text>
      <HojeSection />
      <DesempenhoSection />
      <Button label="Sair" variant="ghost" disabled={logout.isPending} onPress={() => logout.mutate()} />
    </Screen>
  );
}
