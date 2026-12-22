import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { OverviewPeriod } from "@/api/types";
import { DesempenhoSection } from "@/features/voce/DesempenhoSection";
import { GlobalOverviewSection, PERIODS } from "@/features/voce/GlobalOverviewSection";
import { Chip } from "@/ui/Chip";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export default function EstatisticasScreen() {
  const [period, setPeriod] = useState<OverviewPeriod>("week");
  return (
    <Screen scroll>
      <Text variant="title">Estatísticas</Text>
      <View style={styles.chips}>
        {PERIODS.map((p) => (
          <Chip key={p.value} label={p.label} active={p.value === period} onPress={() => setPeriod(p.value)} />
        ))}
      </View>
      <GlobalOverviewSection period={period} />
      <DesempenhoSection />
    </Screen>
  );
}

const styles = StyleSheet.create({ chips: { flexDirection: "row", gap: tokens.space.sm } });
