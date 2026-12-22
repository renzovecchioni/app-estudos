import { useRouter } from "expo-router";

import { useLogout } from "@/api/hooks";
import { HojeSection } from "@/features/hoje/HojeSection";
import { GoalCard } from "@/features/voce/GoalCard";
import { ProfileHeader } from "@/features/voce/ProfileHeader";
import { StreakCard } from "@/features/voce/StreakCard";
import { Button } from "@/ui/Button";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function VoceScreen() {
  const router = useRouter();
  const logout = useLogout();
  return (
    <Screen scroll>
      <Text variant="title">Você</Text>
      <ProfileHeader />
      <GoalCard />
      <StreakCard />
      <Text variant="heading">Hoje</Text>
      <HojeSection />
      <Button label="Provas" variant="ghost" onPress={() => router.push("/voce/provas")} />
      <Button label="Estatísticas" variant="ghost" onPress={() => router.push("/voce/estatisticas")} />
      <Button label="Configurações" variant="ghost" onPress={() => router.push("/voce/configuracoes")} />
      <Button label="Sair" variant="ghost" disabled={logout.isPending} onPress={() => logout.mutate()} />
    </Screen>
  );
}
