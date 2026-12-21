import { StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Props = { correct: number; incorrect: number; emptyMessage: string };

const SIZE = 132;
const STROKE = 16;

export function DonutChart({ correct, incorrect, emptyMessage }: Props) {
  const { colors } = useTheme();
  const total = correct + incorrect;
  if (total === 0) {
    return (
      <Text variant="caption" style={styles.empty}>
        {emptyMessage}
      </Text>
    );
  }
  const r = (SIZE - STROKE) / 2;
  const c = 2 * Math.PI * r;
  const share = correct / total;
  const percent = `${Math.round(share * 100)}%`;
  const legend = `Certas ${correct} · Erradas ${incorrect}`;
  return (
    <View style={styles.wrap} accessible accessibilityLabel={`${percent} de acertos. ${legend}`}>
      <View style={{ width: SIZE, height: SIZE }}>
        <Svg width={SIZE} height={SIZE}>
          <Circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={r}
            stroke={colors.chart.wrong}
            strokeWidth={STROKE}
            fill="none"
          />
          {correct > 0 && (
            <Circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={r}
              stroke={colors.chart.right}
              strokeWidth={STROKE}
              fill="none"
              strokeDasharray={`${c * share} ${c}`}
              transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            />
          )}
        </Svg>
        <View style={styles.center} pointerEvents="none">
          <Text variant="heading">{percent}</Text>
        </View>
      </View>
      <Text variant="caption">{legend}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { paddingVertical: tokens.space.md },
  wrap: { alignItems: "center", gap: tokens.space.sm },
  center: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});
