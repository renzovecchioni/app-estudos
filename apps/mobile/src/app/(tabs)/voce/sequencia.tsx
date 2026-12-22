import { useRouter } from "expo-router";
import { useState } from "react";
import { Flame } from "lucide-react-native";

import { useCalendar, useSettings, useStreak } from "@/api/productivity";
import { StreakStats } from "@/features/voce/StreakCard";
import { Button } from "@/ui/Button";
import { CalendarGrid } from "@/ui/CalendarGrid";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function SequenciaScreen() {
  const router = useRouter();
  const settings = useSettings();
  if (settings.isError) return <Screen><ErrorState onRetry={() => settings.refetch()} /></Screen>;
  if (!settings.data) return <Screen><Text>Carregando…</Text></Screen>;
  if (!settings.data.streak_enabled) {
    return (
      <Screen>
        <Text variant="title">Sequência</Text>
        <EmptyState
          icon={Flame}
          title="Ative a sequência em Configurações"
          message="Seus estudos já são registrados. A sequência só aparece quando você a liga."
        />
        <Button label="Abrir configurações" onPress={() => router.push("/voce/configuracoes" as never)} />
      </Screen>
    );
  }
  return <CalendarView />;
}

function CalendarView() {
  const streak = useStreak();
  const [back, setBack] = useState(0); // meses antes do mês de hoje
  const todayIso = streak.data?.today.date;
  const [ty, tm] = (todayIso ?? "1970-01").split("-").map(Number);
  const index = ty * 12 + (tm - 1) - back;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const key = `${year}-${String(month).padStart(2, "0")}`;
  const calendar = useCalendar(key, !!todayIso);

  if (streak.isError) return <Screen><ErrorState onRetry={() => streak.refetch()} /></Screen>;
  if (!streak.data || !todayIso) return <Screen><Text>Carregando…</Text></Screen>;
  return (
    <Screen scroll>
      <Text variant="title">Sequência</Text>
      <CalendarGrid
        year={year}
        month={month}
        days={calendar.data ?? []}
        today={todayIso}
        onPrev={() => setBack((b) => b + 1)}
        onNext={() => setBack((b) => Math.max(b - 1, 0))}
      />
      {calendar.isError ? <ErrorState message="Não foi possível carregar o mês." onRetry={() => calendar.refetch()} /> : null}
      <StreakStats streak={streak.data} />
    </Screen>
  );
}
