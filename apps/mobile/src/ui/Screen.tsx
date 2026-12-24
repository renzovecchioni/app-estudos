import { useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme, useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props = {
  children: ReactNode;
  scroll?: boolean;
  /** Com `scroll`: ativa o puxar para atualizar. A promessa decide quando o indicador some. */
  onRefresh?: () => Promise<unknown>;
  testID?: string;
};

export function Screen({ children, scroll, onRefresh, testID }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      {scroll ? (
        <ScrollView
          testID={testID}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.ink} /> : undefined
          }
        >
          {children}
        </ScrollView>
      ) : (
        <View style={styles.content}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background },
    content: { padding: tokens.space.md, gap: tokens.space.md, flexGrow: 1 },
  });
