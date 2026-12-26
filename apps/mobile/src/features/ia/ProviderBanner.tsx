import { StyleSheet } from "react-native";

import { aiErrorMessage } from "@/api/ai";
import type { AiUsage } from "@/api/types";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** IA fora do ar: sem chave configurada (`available: false`) ou 503 ao ler o uso. */
export function isProviderUnavailable(usage: AiUsage | undefined, error: unknown): boolean {
  if (usage) return !usage.available;
  return error != null && aiErrorMessage(error).code === "unavailable";
}

/**
 * Aviso fixo no topo da IA: modo de teste (provedor `echo`, sem IA real) ou IA indisponível. O resto do
 * app (questões, caderno de erros, materiais) não depende do provedor e segue funcionando.
 */
export function ProviderBanner({ usage, error }: { usage?: AiUsage; error?: unknown }) {
  const { colors } = useTheme();
  if (usage?.is_test) {
    return (
      <Card color={colors.pastel.yellow} style={styles.card} accessibilityRole="summary">
        <Text variant="heading" tone="onPastel">
          Modo de teste: nenhuma IA real está ligada.
        </Text>
        <Text tone="onPastel">
          As respostas começam com [TESTE — sem IA real] e não servem para estudar.
        </Text>
      </Card>
    );
  }
  if (isProviderUnavailable(usage, error)) {
    return (
      <Card color={colors.pastel.peach} style={styles.card} accessibilityRole="summary">
        <Text variant="heading" tone="onPastel">
          A IA não está disponível agora.
        </Text>
        <Text tone="onPastel">Os recursos gratuitos do app continuam funcionando normalmente.</Text>
      </Card>
    );
  }
  return null;
}

const styles = StyleSheet.create({ card: { gap: tokens.space.xs } });
