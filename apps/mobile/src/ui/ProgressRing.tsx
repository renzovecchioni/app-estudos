import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Props = {
  value: number | null;
  size?: number;
  /** `onPastel` (padrão): anel sobre cartão pastel. `onBackground`: sobre o fundo do tema. */
  tone?: "onPastel" | "onBackground";
};

export function ProgressRing({ value, size = 44, tone = "onPastel" }: Props) {
  const { colors } = useTheme();
  const ink = tone === "onPastel" ? colors.onPastel : colors.ink;
  const track = tone === "onPastel" ? "#FFFFFF99" : colors.border;
  const stroke = 4;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const filled = value === null ? 0 : Math.min(Math.max(value, 0), 1);
  const label = value === null ? "—" : `${Math.round(filled * 100)}%`;
  return (
    <View
      style={{ width: size, height: size }}
      accessible
      accessibilityLabel={value === null ? "Sem tentativas ainda" : `${label} de acertos`}
    >
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        {value !== null && (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke={ink}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${circumference * filled} ${circumference}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </Svg>
      <View style={styles.center} pointerEvents="none">
        <Text style={[styles.label, { fontSize: size * 0.24, color: ink }]}>{label}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontFamily: tokens.font.bodyBold },
});
